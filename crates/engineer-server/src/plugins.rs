use crate::{ApiError, AppState};
use axum::{
    extract::{Path, State},
    Json,
};
use engineer_core::{
    config::GlobalConfig,
    plugins::{Change, Registry},
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path as FsPath, PathBuf},
    sync::{Arc, Mutex},
};

type Response = Result<Json<Value>, ApiError>;
type ResultText<T> = Result<T, String>;

// Package code lives outside Engineer. Only trusted release checksums ship with the host.
fn catalog_root(state: &AppState) -> PathBuf {
    if let Some(root) = std::env::var_os("ENGINEER_PLUGIN_CATALOG").filter(|v| !v.is_empty()) {
        return PathBuf::from(root);
    }
    let root = state.global_config_path.with_file_name("catalog");
    if cfg!(debug_assertions) && !root.exists() {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../plugins");
    }
    root
}

fn official(entry: &Value, pins: &Value) -> bool {
    entry["manifest"]["creator"] == "ecplane"
        && entry["manifest"]["id"]
            .as_str()
            .and_then(|id| pins[id].as_str())
            .is_some_and(|digest| entry["digest"] == digest)
}

fn catalog(root: &FsPath, pins: &Value) -> BTreeMap<String, Value> {
    let mut list = BTreeMap::new();
    let Ok(dirs) = fs::read_dir(root) else {
        return list;
    };
    for dir in dirs.flatten() {
        let path = dir.path();
        if !path.join("plugin.yaml").is_file() || path.join("config.yaml").exists() {
            continue;
        }
        // A broken checkout must not block management of installed packages.
        let Ok(mut entry) = Registry::inspect(&path) else {
            continue;
        };
        entry["official"] = json!(official(&entry, pins));
        list.insert(entry["manifest"]["id"].as_str().unwrap().to_owned(), entry);
    }
    list
}

// Only pinned official releases can migrate legacy settings.
// Passwords are transferred as ciphertext. No package command runs at install time.
#[derive(Deserialize)]
struct Legacy {
    source: String,
    fields: Vec<String>,
    records: BTreeMap<String, LegacyRecords>,
}
#[derive(Deserialize)]
struct LegacyRecords {
    fields: Vec<String>,
    secrets: BTreeMap<String, String>,
}
fn legacy(root: &FsPath, id: &str, release: &Value) -> ResultText<Option<Legacy>> {
    let path = root.join(id).join("legacy.json");
    if release["official"] != true || !path.exists() {
        return Ok(None);
    }
    let data = fs::read(path).map_err(|_| "Cannot read migration")?;
    // Recheck after reading the plan in case a checkout changed during installation.
    if Registry::inspect(&root.join(id))?["digest"] != release["digest"] {
        return Err("Release changed during installation".into());
    }
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|_| "Invalid release migration".into())
}
fn project(value: &Value, fields: &[String]) -> Map<String, Value> {
    fields
        .iter()
        .filter(|k| !value[*k].is_null())
        .map(|k| (k.clone(), value[k].clone()))
        .collect()
}
fn migrate(
    state: &AppState,
    registry: &Registry,
    id: &str,
    release: &Value,
    plan: Option<Legacy>,
) -> ResultText<()> {
    let Some(plan) = plan else {
        return Ok(());
    };
    let _guard = crate::http::lock_unpoisoned(&state.mutations);
    let mut global =
        GlobalConfig::load(&state.global_config_path).map_err(|_| "Cannot read legacy settings")?;
    let Some(old) = global.extensions.remove(&plan.source) else {
        return Ok(());
    };
    let old = serde_json::to_value(old).map_err(|_| "Invalid legacy settings")?;
    let mut settings = project(&old, &plan.fields);
    for (key, def) in &plan.records {
        let Some(rows) = old.get(key) else { continue };
        let mut records = Map::new();
        for row in rows.as_array().ok_or("Invalid legacy records")? {
            let mut record = project(row, &def.fields);
            for (new, original) in &def.secrets {
                if !row[original].is_null() {
                    record.insert(new.clone(), row[original].clone());
                }
            }
            let key = row["id"].as_str().ok_or("Missing legacy record ID")?;
            if records
                .insert(key.to_owned(), Value::Object(record))
                .is_some()
            {
                return Err("Duplicate legacy ID".into());
            }
        }
        settings.insert(key.clone(), Value::Object(records));
    }
    registry.import_settings(id, release["digest"].as_str().unwrap(), &settings)?;
    global
        .save(&state.global_config_path)
        .map_err(|_| "Imported settings but could not remove the original copy".into())
}

enum Request {
    Local(Change),
    Catalog(String),
    List,
}
pub async fn install(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    manage(state, Request::Catalog(id)).await
}
pub async fn list(State(state): State<Arc<AppState>>) -> Response {
    manage(state, Request::List).await
}
pub async fn change(State(state): State<Arc<AppState>>, Json(change): Json<Change>) -> Response {
    manage(state, Request::Local(change)).await
}
async fn manage(state: Arc<AppState>, request: Request) -> Response {
    tokio::task::spawn_blocking(move || {
        static LOCK: Mutex<()> = Mutex::new(());
        let _guard = crate::http::lock_unpoisoned(&LOCK);
        apply(
            &state,
            request,
            &catalog_root(&state),
            &serde_json::from_str(include_str!("../official-plugins.json"))
                .expect("invalid official checksums"),
        )
        .map(Json)
        .map_err(ApiError::BadRequest)
    })
    .await
    .map_err(|_| ApiError::Internal("Plugin worker failed".into()))?
}

fn apply(state: &AppState, request: Request, root: &FsPath, pins: &Value) -> ResultText<Value> {
    let mut registry = Registry::open(&state.global_config_path);
    let mut releases = catalog(root, pins);
    let mut result = match request {
        Request::Catalog(id) => {
            let release = releases.get(&id).ok_or("Unknown release")?;
            let plan = legacy(root, &id, release)?;
            registry.change(
                Change::Install {
                    path: root.join(&id),
                },
                &engineer_mcp::reserved_tool_names(),
            )?;
            if let Err(err) = migrate(state, &registry, &id, release, plan) {
                // This installation is new and still disabled. The original config is intact.
                registry.change(Change::Remove { id }, &[])?;
                return Err(err);
            }
            registry.list()?
        }
        Request::Local(change) => registry.change(change, &engineer_mcp::reserved_tool_names())?,
        Request::List => registry.list()?,
    };
    for row in result["plugins"].as_array_mut().unwrap() {
        let Some(id) = row["manifest"]["id"].as_str() else {
            continue;
        };
        let release = releases
            .remove(id)
            .filter(|entry| entry["digest"] == row["digest"]);
        row["in_catalog"] = json!(release.is_some());
        row["official"] = json!(official(row, pins));
    }
    let global =
        GlobalConfig::load(&state.global_config_path).map_err(|_| "Cannot read workspace list")?;
    for (id, entry) in &mut releases {
        entry["imports_settings"] = json!(legacy(root, id, entry)?
            .is_some_and(|plan| global.extensions.contains_key(&plan.source)));
    }
    result["available"] = json!(releases.into_values().collect::<Vec<_>>());
    result["workspaces"] = json!(global.workspaces.keys().collect::<Vec<_>>());
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::store::crypto;

    fn fixture(root: &FsPath, id: &str, creator: &str) -> PathBuf {
        let path = root.join(id);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("plugin.yaml"), format!("id: {id}\nname: Sample\ncreator: {creator}\nversion: '1'\npermissions: {{}}\ncontributes:\n  settings:\n    - key: sample\n      type: text\n")).unwrap();
        path
    }

    #[test]
    fn missing_catalog_is_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::app_state(tmp.path().join("config.yaml"));
        let list = apply(
            &state,
            Request::List,
            &tmp.path().join("missing"),
            &json!({}),
        )
        .unwrap();
        assert_eq!(list["available"], json!([]));
    }

    fn release<'a>(list: &'a Value, id: &str) -> &'a Value {
        list["available"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["manifest"]["id"] == id)
            .unwrap()
    }

    #[test]
    fn community_release_installs_disabled_without_an_official_badge() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::app_state(tmp.path().join("config.yaml"));
        let root = tmp.path().join("catalog");
        fixture(&root, "sample", "community");
        let apply = |state: &AppState, request| super::apply(state, request, &root, &json!({}));
        let list = apply(&state, Request::List).unwrap();
        let entry = release(&list, "sample");
        assert_eq!(entry["manifest"]["creator"], "community");
        assert_eq!(entry["official"], false);
        let installed = apply(&state, Request::Catalog("sample".into())).unwrap();
        let row = &installed["plugins"][0];
        assert_eq!(row["in_catalog"], true);
        assert_eq!(row["official"], false);
        assert_eq!(row["enabled"], false);
    }

    #[test]
    fn catalog_imports_encrypted_settings_only_for_an_explicit_install() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("config.yaml");
        let state = crate::app_state(path.clone());
        let master =
            crypto::load_or_create_key(&path, "master.key", "ENGINEER_MASTER_KEY", "test").unwrap();
        let (nonce, ciphertext) = crypto::seal(&master, "fixture password", "test").unwrap();
        let root = tmp.path().join("catalog");
        let package = fixture(&root, "sql", "ecplane");
        fs::write(
            package.join("plugin.yaml"),
            r#"
id: sql
name: Sample
creator: ecplane
version: "1"
permissions:
  secrets: [credentials.password]
contributes:
  settings:
    - { key: enable_write_operations, type: boolean }
    - key: credentials
      type: records
      fields:
        - { key: name, type: text }
        - { key: password, type: secret }
        - { key: projects, type: workspaces }
"#,
        )
        .unwrap();
        fs::write(package.join("legacy.json"), r#"{"source":"sql_mcp","fields":["enable_write_operations"],"records":{"credentials":{"fields":["name","projects"],"secrets":{"password":"encrypted_password"}}}}"#).unwrap();
        let pins = json!({"sql": Registry::inspect(&package).unwrap()["digest"]});
        let apply = |state: &AppState, request| super::apply(state, request, &root, &pins);
        let legacy = json!({"sql_mcp":{"enabled":true,"enable_write_operations":false,
            "credentials":[{"id":"db_1","name":"QA","db_type":"postgres","database":"db","host":"localhost",
              "projects":["qa"],"encrypted_password":{"nonce":nonce,"ciphertext":ciphertext}}]}});
        fs::write(&path, legacy.to_string()).unwrap();
        // Simulate an unrelated settings save before installation.
        GlobalConfig::load(&path).unwrap().save(&path).unwrap();
        let list = apply(&state, Request::List).unwrap();
        assert_eq!(release(&list, "sql")["imports_settings"], true);
        assert_eq!(list["plugins"], json!([]));
        let installed = apply(&state, Request::Catalog("sql".into())).unwrap();
        let row = &installed["plugins"][0];
        assert_eq!(row["manifest"]["creator"], "ecplane");
        assert_eq!(row["official"], true);
        assert_eq!(row["in_catalog"], true);
        assert_eq!(row["enabled"], false);
        assert_eq!(row["values"]["credentials"]["db_1"]["password"], true);
        assert_eq!(
            row["values"]["credentials"]["db_1"]["projects"],
            json!(["qa"])
        );
        assert!(!installed.to_string().contains(&ciphertext));
        let stored = fs::read_to_string(tmp.path().join("plugins/sql/config.yaml")).unwrap();
        assert!(stored.contains(&ciphertext) && stored.contains(&nonce));
        assert!(!stored.contains("fixture password"));
        assert!(!fs::read_to_string(path).unwrap().contains("sql_mcp"));
        let list = apply(&state, Request::Local(Change::Remove { id: "sql".into() })).unwrap();
        assert_eq!(list["plugins"], json!([]));
        assert_eq!(release(&list, "sql")["imports_settings"], false);
    }

    #[test]
    fn creator_string_and_package_id_do_not_grant_official_status() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::app_state(tmp.path().join("config.yaml"));
        let root = tmp.path().join("catalog");
        let path = fixture(&root, "sql", "ecplane");
        let pins = json!({"sql": Registry::inspect(&path).unwrap()["digest"]});
        fs::write(
            path.join("server.mjs"),
            "throw Error('unexpected execution')",
        )
        .unwrap();
        let list = apply(
            &state,
            Request::Local(Change::Install { path }),
            &tmp.path().join("empty"),
            &pins,
        )
        .unwrap();
        let plugin = &list["plugins"][0];
        assert_eq!(plugin["manifest"]["creator"], "ecplane");
        assert_eq!(plugin["official"], false);
        assert_eq!(plugin["in_catalog"], false);
        assert_eq!(plugin["enabled"], false);
    }
}
