use super::*;
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize)]
pub struct PluginSkill {
    pub name: String,
    pub description: String,
    // The manifest supplies directory paths. Derive the actual file from the
    // validated package, never from a field inside SKILL.md.
    #[serde(skip)]
    pub file: PathBuf,
}

pub(super) fn load(root: &Path, manifest: &Manifest) -> Result<Vec<PluginSkill>> {
    let mut result = Vec::new();
    let mut names = BTreeSet::new();
    for skill in &manifest.contributes.skills {
        if !relative(&skill.path)
            || skill
                .path
                .split(['/', '\\'])
                .any(|part| part.starts_with('.'))
        {
            return Err("Skill path must be a directory inside the package".into());
        }
        let file = root.join(&skill.path).join("SKILL.md");
        let raw = fs::read_to_string(&file)
            .map_err(|_| format!("Cannot read {}/SKILL.md", skill.path))?;
        let raw = raw.replace("\r\n", "\n");
        let (header, body) = raw
            .strip_prefix("---\n")
            .and_then(|s| s.split_once("\n---\n"))
            .ok_or("SKILL.md needs YAML front matter and instructions")?;
        let mut parsed: PluginSkill =
            serde_yaml::from_str(header).map_err(|_| "SKILL.md requires a name and description")?;
        let name = &parsed.name;
        if name.is_empty()
            || name.len() > 64
            || name.starts_with('-')
            || name.ends_with('-')
            || name.contains("--")
            || !name
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            || file
                .parent()
                .and_then(Path::file_name)
                .and_then(|n| n.to_str())
                != Some(name)
        {
            return Err("Skill name must match its lowercase, hyphenated directory name".into());
        }
        if !names.insert(name.clone()) {
            return Err(format!("Duplicate skill: {name}"));
        }
        if parsed.description.trim().is_empty()
            || parsed.description.chars().count() > 1024
            || body.trim().is_empty()
        {
            return Err("Skill needs instructions and a description of 1–1024 characters".into());
        }
        parsed.file = file.canonicalize().map_err(|_| "Cannot resolve SKILL.md")?;
        result.push(parsed);
    }
    Ok(result)
}

impl Registry {
    /// Compare a local skill checkout with a packaged copy including scripts and assets.
    pub fn skill_digest(path: &Path) -> std::result::Result<[u8; 32], String> {
        let mut hash = Sha256::new();
        tree(path, Path::new(""), None, &mut hash)?;
        Ok(hash.finalize().into())
    }

    /// Only advertise skills from packages whose installed bytes still match the grant.
    pub fn skills(&self) -> Vec<PluginSkill> {
        self.state
            .grants
            .iter()
            .filter(|(_, grant)| !grant.skills.is_empty())
            .filter_map(|(id, _)| self.active(id).ok())
            .flat_map(|package| {
                let disabled = self.state.disabled_skills.get(&package.manifest.id);
                package
                    .skills
                    .into_iter()
                    .filter(move |skill| !disabled.is_some_and(|names| names.contains(&skill.name)))
            })
            .collect()
    }
}
