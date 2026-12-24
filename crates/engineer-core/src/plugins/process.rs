use super::*;
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout, Command},
    time::{sleep, timeout},
};

async fn send(input: &mut ChildStdin, msg: Value) -> Result<()> {
    input
        .write_all(format!("{msg}\n").as_bytes())
        .await
        .map_err(|_| "Cannot send plugin request".into())
}
async fn response(lines: &mut Lines<BufReader<ChildStdout>>, id: u32) -> Result<Value> {
    while let Some(line) = lines.next_line().await.map_err(|_| "Plugin read failed")? {
        let mut msg: Value = serde_json::from_str(&line).map_err(|_| "Invalid plugin response")?;
        if msg["id"] == id && msg["method"].is_null() {
            if !msg["result"].is_object() {
                return Err("Plugin RPC failed".into());
            }
            return Ok(msg["result"].take());
        }
    }
    Err("Plugin disconnected".into())
}

pub(super) async fn exchange(
    mut input: ChildStdin,
    output: ChildStdout,
    call: Option<(&str, &Value)>,
) -> Result<Value> {
    let mut lines = BufReader::new(output).lines();
    let init = json!({
        "jsonrpc":"2.0", "id":1, "method":"initialize",
        "params":{"protocolVersion":"2024-11-05","capabilities":{},
                  "clientInfo":{"name":"engineer","version":env!("CARGO_PKG_VERSION")}}
    });
    send(&mut input, init).await?;
    response(&mut lines, 1).await?;
    send(
        &mut input,
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await?;
    if let Some((name, args)) = call {
        let request = json!({
            "jsonrpc":"2.0","id":2,"method":"tools/call",
            "params":{"name":name,"arguments":args}
        });
        send(&mut input, request).await?;
        let result = response(&mut lines, 2).await?;
        if !result["content"].is_array() {
            return Err("Malformed tool result".into());
        }
        return Ok(result);
    }
    let mut tools = vec![];
    let mut params = json!({});
    for id in 2..102 {
        send(
            &mut input,
            json!({"jsonrpc":"2.0","id":id,"method":"tools/list","params":params}),
        )
        .await?;
        let result = response(&mut lines, id).await?;
        tools.extend(
            result["tools"]
                .as_array()
                .ok_or("Missing tools")?
                .iter()
                .cloned(),
        );
        let Some(cursor) = result["nextCursor"].as_str() else {
            return Ok(Value::Array(tools));
        };
        params = json!({"cursor":cursor});
    }
    Err("Too many tool pages".into())
}

pub(super) fn blocking(
    future: impl std::future::Future<Output = Result<Value>> + Send,
) -> Result<Value> {
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "Plugin runtime unavailable")?
                    .block_on(future)
            })
            .join()
            .map_err(|_| "Plugin worker failed")?
    })
}

impl Registry {
    pub(super) async fn run(
        &self,
        p: &Package,
        argv: &[String],
        call: Option<(&str, &Value)>,
        hook: Option<Value>,
        cwd: Option<&Path>,
    ) -> Result<Value> {
        let id = &p.manifest.id;
        let current = || {
            let now = Self::open(&self.global);
            let nonce = |r: &Registry| r.state.grants.get(id).map(|g| g.nonce);
            nonce(&now) == nonce(self)
                && Package::load(p.root.clone()).is_ok_and(|new| new.digest == p.digest)
        };
        let mut env = p.environment(&self.global)?;
        if p.manifest.permissions.context {
            if let (Some(cwd), Some((_, args))) = (cwd, call) {
                self.session_context(cwd, args, &mut env)?;
            }
        }
        if call.is_some() && cwd.is_none() {
            env.insert("ENGINEER_RECORD_CHECK".into(), "1".into());
        }
        let seconds = if hook.is_some() {
            10
        } else {
            p.manifest
                .contributes
                .mcp
                .as_ref()
                .and_then(|m| m.timeout_seconds)
                .unwrap_or(10)
        };
        if !current() {
            return Err("Plugin changed or revoked".into());
        }
        let mut cmd = Command::new(&argv[0]);
        cmd.args(&argv[1..])
            .current_dir(&p.root)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .envs(env)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(if hook.is_some() {
                Stdio::null()
            } else {
                Stdio::piped()
            })
            .stderr(Stdio::null());
        let spawned = cmd.spawn();
        self.audit(
            id,
            &p.manifest.version,
            "launch",
            Value::Null,
            if spawned.is_ok() { "started" } else { "failed" },
        );
        let mut child = spawned
            .map_err(|_| "Cannot launch plugin. Check command and executable permissions")?;
        let mut input = child.stdin.take().unwrap();
        let work = async {
            if let Some(payload) = hook {
                // A failing hook can exit before reading stdin. Report the exit status first.
                let sent = send(&mut input, payload).await;
                drop(input);
                let status = child.wait().await.map_err(|_| "Hook wait failed")?;
                if !status.success() {
                    return Err("Hook exited unsuccessfully".into());
                }
                sent?;
                Ok(Value::Null)
            } else {
                exchange(input, child.stdout.take().unwrap(), call).await
            }
        };
        let revoke = async {
            loop {
                sleep(Duration::from_millis(250)).await;
                if !current() {
                    break;
                }
            }
        };
        let result = tokio::select! {
            res = timeout(Duration::from_secs(seconds), work) => res.unwrap_or_else(|_| Err("Plugin timed out".into())),
            _ = revoke => Err("Plugin revoked".into())
        };
        let _ = child.kill().await;
        result
    }
    // MCP dispatch is synchronous, including inside the stdio runtime.
    fn rpc(&self, p: &Package, call: Option<(&str, &Value)>, cwd: Option<&Path>) -> Result<Value> {
        let m = p
            .manifest
            .contributes
            .mcp
            .as_ref()
            .ok_or("No MCP contribution")?;
        blocking(self.run(p, &m.command, call, None, cwd))
    }
    pub(super) fn discover(&self, p: &Package) -> Result<Vec<Value>> {
        let mut result = self.rpc(p, None, None)?;
        let mut seen = std::collections::BTreeSet::new();
        let mut tools = Vec::new();
        for mut tool in result.as_array_mut().unwrap().drain(..) {
            let local = tool["name"].as_str().ok_or("Missing tool name")?;
            if local.is_empty()
                || !local
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                || !tool["inputSchema"].is_object()
            {
                return Err("Invalid MCP tool".into());
            }
            let name = format!("{}_{}", p.manifest.id, local);
            if !seen.insert(name.clone()) {
                return Err(format!("Duplicate tool {name}"));
            }
            tool["name"] = json!(name);
            tools.push(tool)
        }
        Ok(tools)
    }
    pub fn tools(&self) -> Vec<Value> {
        let mut tools = Vec::new();
        for (id, grant) in &self.state.grants {
            if grant.tools.is_empty() {
                continue;
            }
            if let Ok(p) = self.active(id) {
                match self.discover(&p) {
                    Ok(list) => tools.extend(
                        list.into_iter()
                            .filter(|v| grant.tools.iter().any(|n| v["name"] == *n)),
                    ),
                    Err(_) => {
                        self.audit(id, &p.manifest.version, "discovery", Value::Null, "failed")
                    }
                }
            }
        }
        tools
    }
    // Resolve session identity on the host. Tool arguments cannot override an assigned session.
    fn session_context(
        &self,
        cwd: &Path,
        args: &Value,
        env: &mut BTreeMap<String, String>,
    ) -> Result<()> {
        use crate::{
            config::resolve_workspace,
            state::{load_work_item, Stage},
        };
        let assigned = std::env::var("ENGINEER_WORKSPACE")
            .ok()
            .filter(|s| !s.is_empty());
        let workspace = assigned.as_deref().or_else(|| args["workspace"].as_str());
        let ws = resolve_workspace(workspace, cwd, &self.global).ok();
        env.insert("ENGINEER_CWD".into(), cwd.to_string_lossy().into_owned());
        if let Some(ws) = &ws {
            env.insert("ENGINEER_WORKSPACE".into(), ws.id.clone());
        }
        let item = std::env::var("ENGINEER_ITEM")
            .ok()
            .filter(|v| v != "__workspace__" && !v.is_empty());
        let mut stage = std::env::var("ENGINEER_STAGE")
            .unwrap_or_default()
            .to_ascii_lowercase();
        for id in [item.as_deref(), args["work_item_id"].as_str()]
            .into_iter()
            .flatten()
        {
            let ws = ws.as_ref().ok_or("Cannot resolve work item workspace")?;
            let current = load_work_item(ws, id)
                .map_err(|_| "Cannot resolve work item stage")?
                .readme
                .meta
                .stage;
            if stage.is_empty() || current == Stage::Triage {
                stage = current.to_string()
            }
        }
        env.insert("ENGINEER_STAGE".into(), stage);
        Ok(())
    }

    pub(super) fn check_record(
        &self,
        id: &str,
        digest: &str,
        key: &str,
        record: &str,
    ) -> Result<()> {
        let p = self.active(id)?;
        if digest != p.digest {
            return Err("Package changed".into());
        }
        let check = p
            .manifest
            .contributes
            .settings
            .iter()
            .find(|f| f.key == key)
            .and_then(|f| f.check.as_ref())
            .ok_or("No check defined")?;
        if p.config()?.get(key).and_then(|v| v.get(record)).is_none() {
            return Err("Record unavailable".into());
        }
        let name = format!("{id}_{}", check.tool);
        if !self.state.grants[id].tools.contains(&name) {
            return Err("Check tool unavailable".into());
        }
        let mut args = check.arguments.clone();
        args.insert(check.parameter.clone(), json!(record));
        let result = self.rpc(&p, Some((&check.tool, &Value::Object(args))), None)?;
        if result["isError"] == true {
            return Err("Check failed. Verify the saved settings and plugin dependencies.".into());
        }
        Ok(())
    }

    pub fn call(&self, name: &str, args: &Value, cwd: &Path) -> Result<Value> {
        let (id, _) = self
            .state
            .grants
            .iter()
            .find(|(_, g)| g.tools.iter().any(|n| n == name))
            .ok_or_else(|| {
                self.audit("", "", "call", Value::Null, "unknown_or_disabled");
                "Unknown or disabled plugin tool"
            })?;
        let p = self
            .active(id)
            .inspect_err(|_| self.audit(id, "", "call", json!(name), "denied"))?;
        let local = name
            .strip_prefix(&format!("{id}_"))
            .ok_or("Invalid tool namespace")?;
        let result = self.rpc(&p, Some((local, args)), Some(cwd));
        self.audit(
            id,
            &p.manifest.version,
            "call",
            json!(name),
            if result.as_ref().is_ok_and(|v| v["isError"] != true) {
                "ok"
            } else {
                "failed"
            },
        );
        result
    }
}
