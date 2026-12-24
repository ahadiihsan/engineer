use crate::config::GlobalConfig;
// Only the UI server installs this sink. Emit at the write boundary, never on SSE refresh.
use super::*;
use std::sync::OnceLock;
use tokio::sync::mpsc;

static SINK: OnceLock<mpsc::UnboundedSender<(PathBuf, Value)>> = OnceLock::new();

pub fn start(global: PathBuf) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    if SINK.set(tx).is_err() {
        return;
    }
    tokio::spawn(async move {
        while let Some((root, mut event)) = rx.recv().await {
            let Ok(cfg) = GlobalConfig::load(&global) else {
                continue;
            };
            let Some((workspace, _)) = cfg.workspaces.iter().find(|(_, path)| **path == root)
            else {
                continue;
            };
            event["workspace"] = json!(workspace);
            dispatch(&global, event);
        }
    });
}

pub(crate) fn listening() -> bool {
    SINK.get().is_some()
}
pub(crate) fn committed(dir: &Path, item: &str, kind: &str, mut data: Value) {
    let Some(tx) = SINK.get() else { return };
    let Some(root) = dir.parent().and_then(Path::parent) else {
        return;
    };
    data["event"] = json!(kind);
    data["item_id"] = json!(item);
    data["timestamp"] = json!(chrono::Utc::now());
    data["transition_id"] = json!(format!("{:032x}", rand::random::<u128>()));
    if kind == "verify_finished" {
        data["run_id"] = data["transition_id"].clone()
    }
    let _ = tx.send((root.into(), data));
}
fn dispatch(global: &Path, event: Value) {
    let registry = std::sync::Arc::new(Registry::open(global));
    for id in registry.state.grants.keys() {
        let Ok(p) = registry.active(id) else { continue };
        let p = std::sync::Arc::new(p);
        for (index, hook) in p.manifest.contributes.hooks.iter().enumerate() {
            if hook.event != event["event"] {
                continue;
            }
            let (registry, p, event) = (registry.clone(), p.clone(), event.clone());
            tokio::spawn(async move {
                let target = json!({
                    "event": event["event"], "transition_id": event["transition_id"],
                    "workspace": event["workspace"], "item_id": event["item_id"], "index": index
                });
                let command = &p.manifest.contributes.hooks[index].command;
                let result = registry.run(&p, command, None, Some(event), None).await;
                let outcome = match result.as_ref().err().map(String::as_str) {
                    None => "ok",
                    Some("Plugin timed out") => "timeout",
                    Some("Hook exited unsuccessfully") => "nonzero",
                    _ => "failed",
                };
                registry.audit(&p.manifest.id, &p.manifest.version, "hook", target, outcome);
            });
        }
    }
}
