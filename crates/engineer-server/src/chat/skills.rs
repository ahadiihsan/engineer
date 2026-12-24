//! Per-runner skill discovery. Paths and native command names never come from the browser.
use super::{ChatEmitter, ChatHub, RunningChat};
use axum::{
    extract::{Query, State},
    Json,
};
use engineer_core::plugins::{PluginSkill, Registry};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Default, Clone)]
pub(super) struct Index {
    pub codex: Option<Vec<Choice>>,
    pub commands: HashSet<String>,
    pub loaded: HashSet<PathBuf>,
}

#[derive(Clone, Serialize)]
pub(crate) struct Choice {
    name: String,
    description: String,
    source: String,
    // A distinct spelling for a second implementation of the same skill.
    alias: String,
    #[serde(skip)]
    file: PathBuf,
    #[serde(skip)]
    native: bool,
    #[serde(skip)]
    command: Option<String>,
}

impl Choice {
    fn new(name: String, description: String, source: &str, file: PathBuf) -> Self {
        Self {
            alias: name.clone(),
            name,
            description,
            source: source.into(),
            file,
            native: false,
            command: None,
        }
    }
}

pub(super) fn codex_list(result: &Value) -> Vec<Choice> {
    result["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|row| row["skills"].as_array().into_iter().flatten())
        .filter(|row| row["enabled"] == true)
        .filter_map(|row| {
            let source = if row["pluginId"].is_string() {
                "Codex plugin"
            } else {
                match row["scope"].as_str() {
                    Some("repo") => "Workspace",
                    Some("user") => "Personal",
                    _ => "System",
                }
            };
            let mut skill = Choice::new(
                row["name"].as_str()?.into(),
                row["description"].as_str().unwrap_or_default().into(),
                source,
                PathBuf::from(row["path"].as_str()?),
            );
            skill.native = true;
            Some(skill)
        })
        .collect()
}

// Merge into the child process only. Leave unsupported JSONC or older config
// shapes untouched and fall back to ordinary skill instructions.
pub(super) fn opencode_config(existing: Option<&str>, skills: &[PluginSkill]) -> Option<String> {
    if skills.is_empty() {
        return None;
    }
    let mut config: Value = serde_json::from_str(existing.unwrap_or("{}")).ok()?;
    let roots = config
        .as_object_mut()?
        .entry("skills")
        .or_insert_with(|| json!([]))
        .as_array_mut()?;
    for skill in skills {
        let dir = json!(skill.file.parent()?);
        if !roots.contains(&dir) {
            roots.push(dir);
        }
    }
    Some(config.to_string())
}

fn scan(root: &Path, source: &str, out: &mut Vec<Choice>) {
    let Ok(dirs) = fs::read_dir(root) else { return };
    for entry in dirs.flatten() {
        let file = entry.path().join("SKILL.md");
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
        {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&file) else {
            continue;
        };
        let raw = raw.replace("\r\n", "\n");
        let Some((header, _)) = raw
            .strip_prefix("---\n")
            .and_then(|s| s.split_once("\n---\n"))
        else {
            continue;
        };
        let Ok(meta) = serde_yaml::from_str::<Value>(header) else {
            continue;
        };
        if meta["user-invocable"] == false {
            continue;
        }
        let dir_name = entry.file_name();
        let Some(name) = dir_name.to_str() else {
            continue;
        };
        out.push(Choice::new(
            name.into(),
            meta["description"].as_str().unwrap_or_default().into(),
            source,
            file,
        ));
    }
}

fn local(runner: &str, cwd: &Path) -> Vec<Choice> {
    let roots: &[&str] = match runner {
        "claude" => &[".claude/skills"],
        "opencode" => &[".opencode/skills", ".agents/skills", ".claude/skills"],
        "commandcode" => &[".agents/skills", ".commandcode/skills"],
        "agy" => &[".agents/skills", ".agent/skills"],
        "codex" => &[".agents/skills"],
        _ => &[],
    };
    let mut out = vec![];
    for parent in cwd.ancestors() {
        for folder in roots {
            scan(&parent.join(folder), "Workspace", &mut out);
        }
        if parent.join(".git").exists() {
            break;
        }
    }
    if let Some(home) = dirs::home_dir() {
        let personal: &[&str] = match runner {
            "opencode" => &[
                ".config/opencode/skills",
                ".agents/skills",
                ".claude/skills",
            ],
            "agy" => &[".gemini/antigravity/skills", ".agents/skills"],
            "codex" => &[".agents/skills", ".codex/skills"],
            _ => roots,
        };
        for folder in personal {
            scan(&home.join(folder), "Personal", &mut out);
        }
    }
    out
}

fn merge(runner: &str, cwd: &Path, index: Index, plugins: Vec<PluginSkill>) -> Vec<Choice> {
    let mut choices = Vec::new();
    let native = index.codex.unwrap_or_else(|| local(runner, cwd));
    for plugin in plugins {
        let mut choice = Choice::new(plugin.name, plugin.description, "Plugin", plugin.file);
        choice.native = match runner {
            "codex" => native.iter().any(|s| s.file == choice.file),
            "claude" => {
                let cmd = format!("engineer-skills:{}", choice.name);
                if index.commands.contains(&cmd) {
                    choice.command = Some(cmd);
                }
                choice.command.is_some()
            }
            _ => {
                if index.commands.contains(&choice.name) {
                    choice.command = Some(choice.name.clone());
                }
                choice.command.is_some() || index.loaded.contains(&choice.file)
            }
        };
        choices.push(choice);
    }
    for mut skill in native {
        if index.loaded.contains(&skill.file) {
            continue;
        }
        if index.commands.contains(&skill.name) {
            skill.command = Some(skill.name.clone());
            skill.native = true;
        }
        choices.push(skill);
    }
    let mut seen = HashSet::new();
    let mut files = std::collections::HashMap::<String, Vec<PathBuf>>::new();
    let mut aliases = HashSet::new();
    choices.retain_mut(|s| {
        if s.name.is_empty()
            || !s
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
        {
            return false;
        }
        let file = s.file.canonicalize().unwrap_or_else(|_| s.file.clone());
        if !seen.insert(file.clone()) {
            return false;
        }
        let versions = files.entry(s.name.clone()).or_default();
        if versions.iter().any(|other| identical_skill(other, &file)) {
            return false;
        }
        versions.push(file);
        if !aliases.insert(s.name.clone()) {
            // A plain slash command cannot distinguish a shadowed skill.
            s.command = None;
            let base = format!("{}:{}", s.source.to_lowercase().replace(' ', "-"), s.name);
            s.alias = base.clone();
            let mut i = 2;
            while !aliases.insert(s.alias.clone()) {
                s.alias = format!("{base}-{i}");
                i += 1;
            }
        }
        true
    });
    choices
}

// Compare matching names only. Keep separate versions when scripts or assets differ.
fn identical_skill(a: &Path, b: &Path) -> bool {
    let (Some(left), Some(right)) = (a.parent(), b.parent()) else {
        return false;
    };
    if a.file_name() != Some("SKILL.md".as_ref()) || b.file_name() != a.file_name() {
        return false;
    }
    let Ok(digest) = Registry::skill_digest(left) else {
        return false;
    };
    Registry::skill_digest(right).is_ok_and(|other| other == digest)
}

pub(super) fn requested(text: &str) -> Option<&str> {
    text.split_whitespace()
        .next()?
        .strip_prefix('$')
        .filter(|name| !name.is_empty())
}

impl ChatHub {
    pub(super) async fn plugin_skills(&self) -> Vec<PluginSkill> {
        let Some(config) = self.plugin_config.clone() else {
            return vec![];
        };
        tokio::task::spawn_blocking(move || Registry::open(&config).skills())
            .await
            .unwrap_or_default()
    }
}
impl RunningChat {
    async fn choices(&self) -> Vec<Choice> {
        self.merge_skills(self.hub.plugin_skills().await, true)
            .await
    }

    async fn merge_skills(&self, plugins: Vec<PluginSkill>, include_local: bool) -> Vec<Choice> {
        let (runner, mut index) = {
            let st = self.state.lock().await;
            (st.runner.clone(), st.skills.clone())
        };
        // Implicit turns only need plugin registration status.
        if !include_local && index.codex.is_none() {
            index.codex = Some(Vec::new());
        }
        let cwd = self.base_cfg.cwd.clone();
        tokio::task::spawn_blocking(move || merge(&runner, &cwd, index, plugins))
            .await
            .unwrap_or_default()
    }

    pub(super) async fn skill_prompt(&self, text: &str, wire: Option<String>) -> Option<String> {
        let runner = self.state.lock().await.runner.clone();
        let request = requested(text);
        let plugins = self.hub.plugin_skills().await;
        if request.is_none() && plugins.is_empty() {
            return wire;
        }
        let choices = self.merge_skills(plugins, request.is_some()).await;
        let selected = choices.iter().find(|s| Some(s.alias.as_str()) == request);
        let fallback: Vec<_> = choices
            .iter()
            .filter(|s| s.source == "Plugin" && !s.native)
            .map(|s| json!({"name":s.name,"description":s.description,"file":s.file}))
            .collect();
        let mut instructions = String::new();
        if !fallback.is_empty() {
            let metadata = Value::Array(fallback)
                .to_string()
                .replace('<', "\\u003c")
                .replace('>', "\\u003e");
            instructions = format!(
                "Available Engineer skills. Read the matching SKILL.md on demand. \
                 Resolve assets relative to its directory and follow normal permissions.\n{metadata}"
            );
        }
        if let Some(s) = selected {
            if let Some(cmd) = &s.command {
                let body = wire.as_deref().unwrap_or(text);
                let mut body = body.to_owned();
                if let Some(offset) = body.rfind(text) {
                    let start = offset + text.len() - text.trim_start().len();
                    body.replace_range(start..start + 1 + s.alias.len(), "");
                }
                return Some(format!("/{cmd} {}", body.trim_start()));
            }
            if s.native && runner != "codex" && s.alias == s.name {
                instructions.push_str(&format!(
                    "\nUse the {name} skill for this request.",
                    name = s.name
                ));
            } else if !s.native || runner != "codex" {
                instructions.push_str(&format!(
                    "\nThe user selected ${}. Use the skill at {} for this request.",
                    s.alias,
                    json!(s.file)
                        .to_string()
                        .replace('<', "\\u003c")
                        .replace('>', "\\u003e")
                ));
            }
        }
        super::prepend_system_instruction(wire, text, &instructions)
    }
}

impl ChatEmitter {
    pub(super) async fn codex_input(
        &self,
        text: &str,
        wire: &str,
        attachments: &[super::ChatAttachmentRef],
    ) -> Vec<Value> {
        let mut input = super::drivers::codex::build_codex_input(wire, attachments);
        if let Some(name) = requested(text) {
            if let Some(skill) = self
                .running
                .choices()
                .await
                .into_iter()
                .find(|s| s.alias == name && s.native)
            {
                if skill.alias != skill.name {
                    if let Some(item) = input.iter_mut().find(|i| i["type"] == "text") {
                        item["text"] = json!(item["text"].as_str().unwrap_or_default().replacen(
                            &format!("${name}"),
                            &format!("${}", skill.name),
                            1
                        ));
                    }
                }
                input.push(json!({"type":"skill","name":skill.name,"path":skill.file}));
            }
        }
        input
    }

    pub(super) async fn commands(&self, commands: &Value) {
        self.running.state.lock().await.skills.commands = commands
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["name"].as_str())
            .map(str::to_owned)
            .collect();
    }
}

#[derive(Deserialize)]
pub(crate) struct Lookup {
    workspace: String,
    item: String,
    session: String,
}
pub(crate) async fn list(
    State(state): State<Arc<crate::AppState>>,
    Query(query): Query<Lookup>,
) -> Json<Vec<Choice>> {
    let key = ChatHub::key(&query.workspace, &query.item, &query.session);
    match state.chat_hub.get(&key) {
        Some(chat) => Json(chat.choices().await),
        None => Json(vec![]),
    }
}

impl ChatEmitter {
    pub(super) async fn register_loaded(&self, plugins: &[PluginSkill]) {
        self.running.state.lock().await.skills.loaded =
            plugins.iter().map(|s| s.file.clone()).collect();
    }

    // Expose only approved skill directories. Never pass an entire third-party
    // package to Claude, which would also load unrelated hooks and MCP config.
    pub(super) async fn claude_skills(
        &self,
        cmd: &mut tokio::process::Command,
    ) -> Option<tempfile::TempDir> {
        let plugins = self.running.hub.plugin_skills().await;
        if plugins.is_empty() {
            return None;
        }
        let temp = tempfile::tempdir().ok()?;
        let root = temp.path().join("engineer-skills");
        let skills = root.join("skills");
        fs::create_dir_all(&skills).ok()?;
        for skill in &plugins {
            #[cfg(unix)]
            std::os::unix::fs::symlink(skill.file.parent()?, skills.join(&skill.name)).ok()?;
            #[cfg(windows)]
            std::os::windows::fs::symlink_dir(skill.file.parent()?, skills.join(&skill.name))
                .ok()?;
        }
        cmd.arg("--plugin-dir").arg(root);
        self.register_loaded(&plugins).await;
        Some(temp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn example(root: &Path) -> PluginSkill {
        let dir = root.join("story");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("SKILL.md");
        fs::write(
            &file,
            "---\nname: story\ndescription: Write stories\n---\nDraft a story",
        )
        .unwrap();
        PluginSkill {
            name: "story".into(),
            description: "Write stories".into(),
            file,
        }
    }

    #[test]
    fn merges_identical_copies_but_keeps_distinct_skill_assets_and_hides_paths() {
        let tmp = tempdir().unwrap();
        let workspace = tmp.path().join(".claude/skills");
        let plugin = tmp.path().join("plugin");
        let local = example(&workspace);
        let mut entries = Vec::new();
        scan(&workspace, "Workspace", &mut entries);
        let index = Index {
            codex: Some(entries),
            ..Default::default()
        };
        let combined = merge("codex", tmp.path(), index.clone(), vec![example(&plugin)]);
        assert_eq!(combined.len(), 1);
        assert_eq!(combined[0].source, "Plugin");
        fs::write(local.file.with_file_name("helper.js"), "new").unwrap();
        let combined = merge("codex", tmp.path(), index, vec![example(&plugin)]);
        assert_eq!(combined[1].alias, "workspace:story");
        assert!(!serde_json::to_string(&combined)
            .unwrap()
            .contains("SKILL.md"));
    }

    #[test]
    fn codex_only_accepts_enabled_entries_and_drops_stale_plugin_paths() {
        let data = json!({"data":[{"skills":[
            {"name":"one","scope":"repo","path":"/workspace/one/SKILL.md","enabled":true},
            {"name":"two","scope":"user","path":"/home/two/SKILL.md","enabled":false},
            {"name":"three","scope":"user","path":"/plugins/three/SKILL.md","enabled":true}
        ]}]});
        let index = Index {
            codex: Some(codex_list(&data)),
            loaded: HashSet::from([PathBuf::from("/plugins/three/SKILL.md")]),
            ..Default::default()
        };
        let choices = merge("codex", Path::new("."), index, vec![]);
        assert_eq!(choices.len(), 1);
        assert_eq!(choices[0].source, "Workspace");
        assert_eq!(choices[0].name, "one");
    }

    #[test]
    fn opencode_keeps_user_configuration_and_falls_back_on_unrecognized_shapes() {
        let tmp = tempdir().unwrap();
        let skills = [example(tmp.path())];
        let merged =
            opencode_config(Some(r#"{"theme":"dark","skills":["/existing"]}"#), &skills).unwrap();
        let value: Value = serde_json::from_str(&merged).unwrap();
        assert_eq!(value["theme"], "dark");
        assert_eq!(
            value["skills"],
            json!(["/existing", tmp.path().join("story")])
        );
        assert!(opencode_config(Some("{/*jsonc*/}"), &skills).is_none());
        assert!(opencode_config(Some(r#"{"skills":{}}"#), &skills).is_none());
    }
}
