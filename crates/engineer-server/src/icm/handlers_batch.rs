//! Creates several ICM work items in one request, optionally starting a run for each.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use axum::extract::{Path as AxumPath, State};
use axum::routing::post;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use engineer_core::config::{GlobalConfig, WorkspaceConfig};
use engineer_icm::engine::runtime::start_run;
use engineer_icm::model::{IcmWorkItem, WorkflowRun};
use engineer_icm::IcmStore;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::http::ApiError;
use crate::icm::handlers_runs::{ensure_work_item_id_is_free, generate_slug, save_new_run};
use crate::icm::handlers_runtime_ext::resolve_applied_workflow;
use crate::icm::icm_err_to_api;
use crate::{load_ws, AppState};

pub(crate) fn routes() -> Router<Arc<AppState>> {
    Router::new().route(
        "/api/icm/workspaces/{workspace}/work-items/batch",
        post(batch_create_work_items),
    )
}

#[derive(Debug, Deserialize)]
struct BatchWorkItemInput {
    #[serde(default)]
    id: Option<String>,
    title: String,
    #[serde(default)]
    objective: String,
    #[serde(default)]
    work_type: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default = "default_true_bool")]
    start_run: bool,
}

fn default_true_bool() -> bool {
    true
}

#[derive(Debug, Deserialize)]
struct BatchCreateWorkItemsRequest {
    items: Vec<BatchWorkItemInput>,
}

/// Validates the whole batch before writing anything, so a bad entry cannot leave the
/// earlier ones behind.
async fn batch_create_work_items(
    State(state): State<Arc<AppState>>,
    AxumPath(workspace): AxumPath<String>,
    Json(body): Json<BatchCreateWorkItemsRequest>,
) -> Result<Json<Value>, ApiError> {
    if body.items.is_empty() {
        return Err(ApiError::bad_request(
            "`items` must contain at least one work item",
        ));
    }
    let global = GlobalConfig::load(&state.global_config_path)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let ws = load_ws(&state, &workspace)?;
    let store = state.icm.store_for(&state.global_config_path, &ws);

    let now = Utc::now();
    let wants_run: Vec<bool> = body.items.iter().map(|raw| raw.start_run).collect();
    let items = validate_items(&store, body.items, now)?;
    let runs = prepare_runs(&global, &ws, &store, &items, &wants_run, now)?;

    let mut created = Vec::with_capacity(items.len());
    for (item, run) in items.into_iter().zip(runs) {
        store.create_work_item(&item).map_err(icm_err_to_api)?;
        let item = match &run {
            Some(run) => save_new_run(&store, item, run)?,
            None => item,
        };
        created.push(json!({ "work_item": item, "run_id": run.map(|run| run.id) }));
    }
    Ok(Json(json!({ "items": created })))
}

fn validate_items(
    store: &IcmStore,
    raw_items: Vec<BatchWorkItemInput>,
    now: DateTime<Utc>,
) -> Result<Vec<IcmWorkItem>, ApiError> {
    let mut seen = BTreeSet::new();
    let mut items = Vec::with_capacity(raw_items.len());
    for (idx, raw) in raw_items.into_iter().enumerate() {
        let title = raw.title.trim();
        if title.is_empty() {
            return Err(ApiError::bad_request(format!(
                "items[{idx}].title is required"
            )));
        }
        let id = match raw.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => id.to_owned(),
            None => generate_slug("wi"),
        };
        ensure_work_item_id_is_free(store, &id)?;
        // macOS file names ignore case, so `One` and `one` would share a folder.
        if !seen.insert(id.to_lowercase()) {
            return Err(ApiError::bad_request(format!(
                "items[{idx}].id '{id}' is used more than once"
            )));
        }
        let work_type = raw
            .work_type
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| matches!(s.as_str(), "feature" | "issue" | "product"))
            .unwrap_or_else(|| "feature".to_owned());
        items.push(IcmWorkItem {
            id,
            title: title.to_owned(),
            objective: raw.objective.trim().to_owned(),
            work_type,
            tags: raw.tags,
            metadata: BTreeMap::new(),
            active_run_id: None,
            created_at: now,
            updated_at: now,
        });
    }
    Ok(items)
}

/// Builds, without saving, the first run of every item that asked for one.
fn prepare_runs(
    global: &GlobalConfig,
    ws: &WorkspaceConfig,
    store: &IcmStore,
    items: &[IcmWorkItem],
    wants_run: &[bool],
    now: DateTime<Utc>,
) -> Result<Vec<Option<WorkflowRun>>, ApiError> {
    if !wants_run.contains(&true) {
        return Ok(vec![None; items.len()]);
    }
    let Some((scope, wf_id, _, version)) = resolve_applied_workflow(global, ws, store)? else {
        return Err(ApiError::bad_request(format!(
            "Workspace '{}' has no applied workflow to start a run",
            ws.id
        )));
    };
    let wf = store
        .load_workflow_version(scope, &wf_id, version)
        .map_err(icm_err_to_api)?;
    let policies = store.resolve_pinned_policies(&wf).map_err(icm_err_to_api)?;
    items
        .iter()
        .zip(wants_run)
        .map(|(item, &wanted)| {
            wanted
                .then(|| start_run(generate_slug("run"), item, &wf, policies.clone(), now))
                .transpose()
                .map_err(icm_err_to_api)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::{header, Request, StatusCode};
    use engineer_core::config::init_workspace;
    use engineer_icm::model::{PolicyScope, RunExecutionState, WorkflowDef};
    use tempfile::TempDir;
    use tower::ServiceExt as _;

    struct TestEnv {
        _tmp: TempDir,
        state: Arc<AppState>,
        store: IcmStore,
    }

    async fn setup_env(assign_workflow: bool) -> TestEnv {
        let tmp = TempDir::new().expect("tempdir");
        let global_cfg = tmp.path().join("config.yaml");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).expect("create repo");
        let artifacts = tmp.path().join("artifacts");
        let ws = init_workspace("demo", &artifacts, "app", &repo, "main", None, &global_cfg)
            .expect("init ws");
        let state = crate::app_state(global_cfg);
        let store = state.icm.store_for(&state.global_config_path, &ws);
        let env = TestEnv {
            _tmp: tmp,
            state,
            store,
        };
        if assign_workflow {
            let node = |id: &str, kind: &str| json!({ "id": id, "name": id, "kind": { "type": kind }, "participant": { "kind": "system" }, "profile": "cognitive" });
            let wf: WorkflowDef = serde_json::from_value(json!({
                "id": "wf",
                "scope": "workspace",
                "name": "Workflow",
                "nodes": [node("start", "start"), node("end", "end")],
                "edges": [{ "id": "e1", "from": "start", "to": "end", "kind": "forward" }]
            }))
            .expect("workflow");
            env.store.save_workflow_draft(&wf).expect("save draft");
            env.store
                .publish_workflow(PolicyScope::Workspace, "wf")
                .expect("publish");
            let (status, body) = send(
                &env,
                "PUT",
                "/api/icm/workspaces/demo/workflow-assignment",
                json!({ "workflow": { "scope": "workspace", "id": "wf" } }),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "assign: {body}");
        }
        env
    }

    async fn send(env: &TestEnv, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .expect("request");
        let resp = crate::http::router::routes(Arc::clone(&env.state))
            .oneshot(req)
            .await
            .expect("response");
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), usize::MAX).await.expect("bytes");
        (status, serde_json::from_slice(&bytes).expect("json"))
    }

    async fn create(env: &TestEnv, items: Value) -> (StatusCode, Value) {
        send(
            env,
            "POST",
            "/api/icm/workspaces/demo/work-items/batch",
            json!({ "items": items }),
        )
        .await
    }

    fn saved_ids(env: &TestEnv) -> Vec<String> {
        let items = env.store.list_work_items().expect("list");
        items.into_iter().map(|item| item.id).collect()
    }

    #[tokio::test]
    async fn created_items_point_at_their_started_run() {
        let env = setup_env(true).await;

        let (status, body) = create(&env, json!([{ "id": "one", "title": "One" }])).await;

        assert_eq!(status, StatusCode::OK, "{body}");
        let run_id = body["items"][0]["run_id"].as_str().expect("run id");
        assert_eq!(body["items"][0]["work_item"]["active_run_id"], run_id);
        let saved = env.store.load_work_item("one").expect("saved item");
        assert_eq!(saved.active_run_id.as_deref(), Some(run_id));
        env.store.load_run("one", run_id).expect("saved run");
        let run_dir = env.store.run_dir("one", run_id).expect("run dir");
        let on_disk = std::fs::read_dir(run_dir).expect("run files").count();
        assert!(on_disk >= 2, "run and execution state are both on disk");
        assert_eq!(
            env.store
                .load_execution_state("one", run_id)
                .expect("execution state"),
            RunExecutionState::default()
        );
    }

    #[tokio::test]
    async fn existing_work_item_is_never_overwritten() {
        let env = setup_env(true).await;
        let (status, body) = create(&env, json!([{ "id": "one", "title": "Original" }])).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let before = env.store.load_work_item("one").expect("item");

        let (status, body) = create(
            &env,
            json!([{ "id": "new", "title": "New" }, { "id": "one", "title": "Replacement" }]),
        )
        .await;

        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(env.store.load_work_item("one").expect("item"), before);
        assert_eq!(saved_ids(&env), ["one"]);
    }

    #[tokio::test]
    async fn unreadable_work_item_is_not_treated_as_free() {
        let env = setup_env(true).await;
        let dir = env.store.work_item_dir("one").expect("dir");
        std::fs::create_dir_all(&dir).expect("create dir");
        let file = dir.join("work_item.yaml");
        std::fs::write(&file, "title: [broken").expect("write");

        let (status, body) = create(&env, json!([{ "id": "one", "title": "One" }])).await;

        assert!(!status.is_success(), "{body}");
        let kept = std::fs::read_to_string(&file).expect("read");
        assert_eq!(kept, "title: [broken");
    }

    #[tokio::test]
    async fn invalid_batch_creates_nothing() {
        let env = setup_env(true).await;
        for bad in [
            json!({ "id": "two", "title": "  " }),
            json!({ "id": "../two", "title": "Two" }),
            json!({ "id": "one", "title": "Same ID" }),
            json!({ "id": "ONE", "title": "Same ID on macOS" }),
        ] {
            let (status, body) = create(&env, json!([{ "id": "one", "title": "One" }, bad])).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
            assert!(saved_ids(&env).is_empty(), "partial batch after: {body}");
        }
    }

    #[tokio::test]
    async fn run_without_assigned_workflow_creates_nothing() {
        let env = setup_env(false).await;

        let (status, body) = create(
            &env,
            json!([{ "title": "No run", "start_run": false }, { "title": "Run" }]),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(saved_ids(&env).is_empty());

        let (status, body) = create(&env, json!([{ "title": "No run", "start_run": false }])).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body["items"][0]["run_id"].is_null());
        assert_eq!(saved_ids(&env).len(), 1);
    }
}
