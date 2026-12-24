//! User-wide packages. Trust lives outside installable trees.
pub mod events;
mod manifest;
mod process;
mod secrets;
mod settings;
mod skills;
use secrets::*;
pub use skills::PluginSkill;
#[cfg(test)]
mod tests;
use crate::config::write_atomic;
use manifest::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, String>;
type Values = Map<String, Value>;

#[derive(Default, Serialize, Deserialize)]
struct State {
    grants: BTreeMap<String, Grant>,
    #[serde(default)]
    disabled_skills: BTreeMap<String, std::collections::BTreeSet<String>>,
    theme: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Grant {
    digest: String,
    tools: Vec<String>,
    #[serde(default)]
    skills: Vec<String>,
    nonce: u64,
}
struct Package {
    manifest: Manifest,
    root: PathBuf,
    digest: String,
    theme: Value,
    skills: Vec<PluginSkill>,
}
pub struct Registry {
    global: PathBuf,
    base: PathBuf,
    state: State,
}

fn executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    true
}

fn tree(dir: &Path, relative: &Path, copy: Option<&Path>, hash: &mut Sha256) -> Result<()> {
    let mut entries = fs::read_dir(dir.join(relative))
        .map_err(|_| "Cannot read package")?
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(|_| "Cannot read entry")?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        // A plugin may be a standalone Git checkout. Never copy repository metadata.
        if e.file_name() == ".git" {
            continue;
        }
        let path = relative.join(e.file_name());
        let ty = e.file_type().map_err(|_| "Cannot inspect package")?;
        if !ty.is_file() && !ty.is_dir() {
            return Err("Symlinks and special files are forbidden".into());
        }
        if path == Path::new("config.yaml") {
            if copy.is_some() || !ty.is_file() {
                return Err("config.yaml is managed by Engineer".into());
            }
            continue;
        }
        let name = path.to_str().ok_or("Invalid package filename")?;
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name);
        hash.update([ty.is_dir() as u8]);
        if ty.is_dir() {
            if let Some(dest) = copy {
                fs::create_dir(dest.join(&path)).map_err(|_| "Cannot copy directory")?;
            }
            tree(dir, &path, copy, hash)?;
        } else {
            let mut file = fs::File::open(e.path()).map_err(|_| "Cannot read package file")?;
            let mut content = Sha256::new();
            let mut buffer = vec![0; 65536];
            loop {
                let size = std::io::Read::read(&mut file, &mut buffer)
                    .map_err(|_| "Cannot hash package file")?;
                if size == 0 {
                    break;
                }
                content.update(&buffer[..size]);
            }
            hash.update(content.finalize());
            if let Some(dest) = copy {
                fs::copy(e.path(), dest.join(path)).map_err(|_| "Cannot copy file")?;
            }
        }
    }
    Ok(())
}
fn manifest(root: &Path) -> Result<Manifest> {
    let raw =
        fs::read_to_string(root.join("plugin.yaml")).map_err(|_| "Cannot read plugin.yaml")?;
    let m: Manifest = serde_yaml::from_str(&raw)
        .map_err(|e| format!("Invalid plugin.yaml at {:?}", e.location()))?;
    m.validate()?;
    Ok(m)
}
impl Package {
    fn load(root: PathBuf) -> Result<Self> {
        if root.is_symlink() || root.parent().is_some_and(Path::is_symlink) {
            return Err("Package cannot be a symlink".into());
        }
        let mut hash = Sha256::new();
        tree(&root, Path::new(""), None, &mut hash)?;
        let manifest = manifest(&root)?;
        if root.file_name().and_then(|s| s.to_str()) != Some(&manifest.id) {
            return Err("Directory must match id".into());
        }
        let skills = skills::load(&root, &manifest)?;
        let theme = tokens(&root, manifest.contributes.theme.as_ref())?;
        Ok(Self {
            manifest,
            skills,
            root,
            digest: hash
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<Vec<_>>()
                .join(""),
            theme,
        })
    }
    fn config(&self) -> Result<Values> {
        let path = self.root.join("config.yaml");
        if !path.exists() {
            return Ok(Values::new());
        }
        serde_yaml::from_str(&fs::read_to_string(path).map_err(|_| "Cannot read settings")?)
            .map_err(|_| "Invalid config.yaml".into())
    }
}

impl Registry {
    pub fn inspect(path: &Path) -> Result<Value> {
        let p = Package::load(path.to_owned())?;
        Ok(json!({"manifest":p.manifest,"digest":p.digest,"skills":p.skills}))
    }
    pub fn import_settings(&self, id: &str, digest: &str, values: &Values) -> Result<()> {
        if !valid_id(id) {
            return Err("Invalid id".into());
        }
        let p = Package::load(self.root().join(id))?;
        if p.digest != digest || p.root.join("config.yaml").exists() {
            return Err("Cannot overwrite plugin settings".into());
        }
        p.write_settings(values)
    }
    pub fn open(global: &Path) -> Self {
        let base = global
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .to_owned();
        let state = fs::read(base.join("plugin-state.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            global: global.into(),
            base,
            state,
        }
    }
    fn persist(&self) -> Result<()> {
        write_atomic(
            &self.base.join("plugin-state.json"),
            &serde_json::to_vec(&self.state).map_err(|_| "Invalid plugin state")?,
        )
        .map_err(|_| "Cannot save plugin state".into())
    }
    fn root(&self) -> PathBuf {
        self.base.join("plugins")
    }
    fn audit(&self, id: &str, version: &str, action: &str, target: Value, outcome: &str) {
        if let Ok(mut file) = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(self.base.join("plugin-audit.jsonl"))
        {
            let entry = json!({
                "timestamp":chrono::Utc::now(),"id":id,"version":version,"action":action,
                "target":target,"outcome":outcome,
                "workspace":target.get("workspace").cloned().or_else(||std::env::var("ENGINEER_WORKSPACE").ok().map(Value::String)),
                "item_id":target.get("item_id").cloned().or_else(||std::env::var("ENGINEER_ITEM").ok().map(Value::String))
            });
            let _ = file.write_all(format!("{entry}\n").as_bytes());
        }
    }
    fn revoke(&mut self, id: &str) {
        self.state.grants.remove(id);
        if self.state.theme.as_deref() == Some(id) {
            self.state.theme = None
        }
    }
    fn active(&self, id: &str) -> Result<Package> {
        let grant = self.state.grants.get(id).ok_or("Plugin disabled")?;
        let p = Package::load(self.root().join(id))?;
        if grant.digest != p.digest {
            return Err("Package changed. Review again".into());
        }
        Ok(p)
    }
    pub fn list(&mut self) -> Result<Value> {
        let mut rows = Vec::new();
        let mut theme = Value::Null;
        let stale: Vec<_> = self
            .state
            .grants
            .keys()
            .filter(|id| self.active(id).is_err())
            .cloned()
            .collect();
        for id in &stale {
            self.revoke(id);
            self.audit(id, "", "invalidate", Value::Null, "revoked")
        }
        if !stale.is_empty() {
            self.persist()?
        }
        let root = self.root();
        if root.exists() {
            let mut paths = fs::read_dir(root)
                .map_err(|_| "Cannot list plugins")?
                .flatten()
                .map(|e| e.path())
                .collect::<Vec<_>>();
            paths.sort();
            for path in paths {
                let id = path.file_name().unwrap_or_default().to_string_lossy();
                let row = self
                    .describe(&path)
                    .unwrap_or_else(|error| json!({"path":id,"error":error}));
                if row["selected"] == true {
                    theme = row["theme"].clone()
                }
                rows.push(row)
            }
        }
        Ok(json!({"plugins":rows,"theme":theme}))
    }
    fn describe(&self, path: &Path) -> Result<Value> {
        let p = Package::load(path.to_owned())?;
        let id = &p.manifest.id;
        let stored = p.config()?;
        let values = p.project(&p.manifest.contributes.settings, &stored, None, "")?;
        let grant = self.state.grants.get(id).filter(|g| g.digest == p.digest);
        let selected = grant.is_some() && self.state.theme.as_ref() == Some(id);
        let error = grant.and_then(|_| p.environment(&self.global).err());
        Ok(json!({
            "manifest":p.manifest, "digest":p.digest, "enabled":grant.is_some(), "skills":p.skills,
            "disabled_skills":self.state.disabled_skills.get(id),
            "selected":selected, "theme":if selected {Some(p.theme)}else{None},
            "values":values,"error":error,"tools":grant.map(|g|&g.tools)
        }))
    }
    fn install(&self, source: &Path) -> Result<String> {
        if source.is_symlink() || !source.is_dir() {
            return Err("Select a local package directory".into());
        }
        let entry = source.join("plugin.yaml");
        if !entry.is_file() || entry.is_symlink() {
            return Err("Select a directory containing plugin.yaml".into());
        }
        let source_id = manifest(source)?.id;
        let root = self.root();
        fs::create_dir_all(&root).map_err(|_| "Cannot create plugins directory")?;
        let staging = tempfile::tempdir_in(&self.base).map_err(|_| "Cannot stage package")?;
        if staging
            .path()
            .canonicalize()
            .map_err(|_| "Invalid destination")?
            .starts_with(source.canonicalize().map_err(|_| "Invalid source")?)
        {
            return Err("Source contains Engineer data".into());
        }
        let copy = staging.path().join(".copy");
        fs::create_dir(&copy).map_err(|_| "Cannot stage package")?;
        tree(source, Path::new(""), Some(&copy), &mut Sha256::new())?;
        let id = manifest(&copy)?.id;
        if id != source_id {
            return Err("Plugin identity changed during installation".into());
        }
        let dest = root.join(&id);
        if dest.exists() || dest.is_symlink() {
            return Err("Plugin already installed".into());
        }
        let staged = staging.path().join(&id);
        fs::rename(copy, &staged).map_err(|_| "Cannot stage package")?;
        Package::load(staged.clone())?;
        fs::rename(staged, dest).map_err(|_| "Cannot install plugin")?;
        Ok(id)
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Install {
        path: PathBuf,
    },
    Enable {
        id: String,
        digest: String,
    },
    Skill {
        id: String,
        digest: String,
        name: String,
        enabled: bool,
    },
    Disable {
        id: String,
    },
    Remove {
        id: String,
    },
    Settings {
        id: String,
        digest: String,
        values: Values,
    },
    Check {
        id: String,
        digest: String,
        key: String,
        record: String,
    },
    Theme {
        id: Option<String>,
    },
}
impl Registry {
    pub fn change(&mut self, change: Change, reserved: &[String]) -> Result<Value> {
        let (id, action) = match &change {
            Change::Check { id, .. } => (id.as_str(), "check"),
            Change::Install { .. } => ("", "install"),
            Change::Enable { id, .. } => (id.as_str(), "enable"),
            Change::Skill { id, .. } => (id.as_str(), "skill"),
            Change::Disable { id } => (id.as_str(), "disable"),
            Change::Remove { id } => (id.as_str(), "remove"),
            Change::Settings { id, .. } => (id.as_str(), "settings"),
            Change::Theme { id } => (id.as_deref().unwrap_or(""), "theme"),
        };
        if (!id.is_empty() && !valid_id(id))
            || (id.is_empty()
                && !matches!(change, Change::Install { .. } | Change::Theme { id: None }))
        {
            return Err("Invalid or reserved plugin id".into());
        }
        if self.root().is_symlink() {
            return Err("Plugins directory cannot be a symlink".into());
        }
        let path = self.root().join(id);
        let mut version = String::new();
        let mut target = id.to_string();
        let result = (|| -> Result<()> {
            match &change {
                Change::Skill {
                    digest,
                    name,
                    enabled,
                    ..
                } => {
                    let package = self.active(id)?;
                    if package.digest != *digest
                        || !package.skills.iter().any(|skill| skill.name == *name)
                    {
                        return Err("Skill unavailable. Refresh and review the plugin.".into());
                    }
                    version = package.manifest.version;
                    let disabled = self.state.disabled_skills.entry(id.into()).or_default();
                    if *enabled {
                        disabled.remove(name);
                    } else {
                        disabled.insert(name.clone());
                    }
                    target = format!("{id}/{name}");
                }
                Change::Check {
                    id,
                    digest,
                    key,
                    record,
                } => return self.check_record(id, digest, key, record),
                Change::Install { path: source } => {
                    target = self.install(source)?;
                    self.revoke(&target);
                    self.state.disabled_skills.remove(&target);
                    version = Package::load(self.root().join(&target))?.manifest.version;
                }
                Change::Theme { id } => {
                    if let Some(id) = id {
                        let p = self.active(id)?;
                        if p.theme.is_null() {
                            return Err("No theme".into());
                        }
                        version = p.manifest.version;
                    }
                    self.state.theme = id.clone();
                }
                Change::Disable { .. } | Change::Remove { .. } => {
                    if let Ok(p) = Package::load(path.clone()) {
                        version = p.manifest.version
                    }
                    self.revoke(id);
                    if matches!(change, Change::Remove { .. }) {
                        self.state.disabled_skills.remove(id);
                    }
                    self.persist()?;
                    if matches!(change, Change::Remove { .. }) {
                        if path.is_symlink() || !path.join("plugin.yaml").is_file() {
                            return Err("Not an installed plugin directory".into());
                        }
                        fs::remove_dir_all(path).map_err(|_| "Cannot remove plugin")?
                    }
                    return Ok(());
                }
                Change::Enable { digest, .. } | Change::Settings { digest, .. } => {
                    let p = Package::load(path)?;
                    version = p.manifest.version.clone();
                    if &p.digest != digest {
                        return Err("Package changed. Refresh and review again".into());
                    }
                    if let Change::Settings { values, .. } = &change {
                        p.settings(&self.global, values)?;
                        return Ok(());
                    }
                    p.environment(&self.global)?;
                    for argv in p.manifest.commands() {
                        let binary = &argv[0];
                        let exists = if binary.contains('/') {
                            executable(&p.root.join(binary))
                        } else {
                            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                                .any(|path| executable(&path.join(binary)))
                        };
                        if !exists {
                            return Err(format!("Missing command: {binary}"));
                        }
                    }
                    let skills: Vec<_> = p.skills.iter().map(|s| s.name.clone()).collect();
                    for name in &skills {
                        if self
                            .state
                            .grants
                            .iter()
                            .any(|(owner, grant)| owner != id && grant.skills.contains(name))
                        {
                            return Err(format!("Skill already registered: {name}"));
                        }
                    }
                    let mut tools = vec![];
                    if p.manifest.contributes.mcp.is_some() {
                        for tool in self.discover(&p)? {
                            let name = tool["name"].as_str().unwrap().to_owned();
                            if reserved.contains(&name)
                                || self
                                    .state
                                    .grants
                                    .iter()
                                    .any(|(owner, g)| owner != id && g.tools.contains(&name))
                            {
                                return Err(format!("Tool already registered: {name}"));
                            }
                            tools.push(name)
                        }
                    }
                    self.state.grants.insert(
                        id.into(),
                        Grant {
                            digest: digest.clone(),
                            tools,
                            skills,
                            nonce: rand::random(),
                        },
                    );
                }
            }
            self.persist()
        })();
        self.audit(
            &target,
            &version,
            action,
            Value::Null,
            if result.is_ok() { "ok" } else { "failed" },
        );
        result?;
        self.list()
    }
}
