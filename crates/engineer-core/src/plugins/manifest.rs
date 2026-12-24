use super::*;
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub creator: Option<String>,
    pub description: Option<String>,
    pub summary: Option<String>,
    pub requirements: Option<String>,
    pub icon: Option<String>,
    #[serde(default)]
    pub examples: Vec<String>,
    pub version: String,
    pub permissions: Permissions,
    pub contributes: Contributions,
}
#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Permissions {
    pub exec: bool,
    pub context: bool,
    pub network: Vec<String>,
    pub secrets: Vec<String>,
}
#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Contributions {
    pub mcp: Option<Mcp>,
    pub skills: Vec<Skill>,
    pub hooks: Vec<Hook>,
    pub settings: Vec<Field>,
    pub theme: Option<Theme>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Skill {
    pub path: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mcp {
    pub command: Vec<String>,
    pub tools_prefix: Option<String>,
    pub timeout_seconds: Option<u64>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hook {
    pub event: String,
    pub command: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Theme {
    pub stylesheet: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub key: String,
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub fields: Vec<Field>,
    pub item_label: Option<String>,
    pub check: Option<RecordCheck>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordCheck {
    pub tool: String,
    pub parameter: String,
    pub arguments: Values,
}

pub fn valid_id(s: &str) -> bool {
    s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}
pub fn relative(s: &str) -> bool {
    !s.is_empty()
        && Path::new(s).components().all(|c| {
            matches!(
                c,
                std::path::Component::Normal(_) | std::path::Component::CurDir
            )
        })
}
impl Manifest {
    pub fn commands(&self) -> impl Iterator<Item = &Vec<String>> {
        self.contributes
            .mcp
            .iter()
            .map(|m| &m.command)
            .chain(self.contributes.hooks.iter().map(|h| &h.command))
    }
    pub fn validate(&self) -> Result<()> {
        let c = &self.contributes;
        if !valid_id(&self.id) {
            return Err("Invalid or reserved id".into());
        }
        if self.name.trim().is_empty() || self.version.trim().is_empty() {
            return Err("Missing name or version".into());
        }
        if c.mcp.is_none()
            && c.skills.is_empty()
            && c.hooks.is_empty()
            && c.theme.is_none()
            && c.settings.is_empty()
        {
            return Err("Empty contributes".into());
        }
        if let Some(prefix) = c.mcp.as_ref().and_then(|m| m.tools_prefix.as_ref()) {
            if *prefix != format!("{}_", self.id) {
                return Err("tools_prefix must match id_".into());
            }
        }
        if c.mcp
            .as_ref()
            .and_then(|m| m.timeout_seconds)
            .is_some_and(|v| !(1..=120).contains(&v))
        {
            return Err("Invalid timeout_seconds".into());
        }
        for command in self.commands() {
            if !self.permissions.exec {
                return Err("Command requires permissions.exec".into());
            }
            if command
                .first()
                .is_none_or(|s| s.trim().is_empty() || !relative(s))
                || command.iter().any(|s| {
                    s.contains('\0')
                        || Path::new(s)
                            .components()
                            .any(|p| matches!(p, std::path::Component::ParentDir))
                })
            {
                return Err("Invalid command or package path".into());
            }
        }
        for hook in &c.hooks {
            if !matches!(
                hook.event.as_str(),
                "stage_entered" | "ticket_done" | "delivered" | "verify_finished"
            ) {
                return Err("Unknown hook event".into());
            }
        }
        validate_fields(&c.settings, false)?;
        for key in &self.permissions.secrets {
            if !c.settings.iter().any(|f| {
                (f.kind == "secret" && f.key == *key)
                    || f.fields.iter().any(|child| {
                        child.kind == "secret" && format!("{}.{}", f.key, child.key) == *key
                    })
            }) {
                return Err("permissions.secrets requires matching secret fields".into());
            }
        }
        Ok(())
    }
}

fn validate_fields(fields: &[Field], nested: bool) -> Result<()> {
    let mut keys = BTreeSet::new();
    for f in fields {
        if f.key.is_empty()
            || !f
                .key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || !keys.insert(f.key.to_uppercase())
        {
            return Err("Invalid or duplicate settings key".into());
        }
        if !matches!(
            f.kind.as_str(),
            "text" | "boolean" | "number" | "choice" | "secret" | "records" | "workspaces"
        ) || (f.kind == "choice") == f.choices.is_empty()
            || f.choices.iter().any(|v| v.trim().is_empty())
            || f.choices.iter().collect::<BTreeSet<_>>().len() != f.choices.len()
        {
            return Err(format!("Invalid type or choices for {}", f.key));
        }
        if f.kind == "records" {
            if nested || f.fields.is_empty() {
                return Err("Expected non-nested record fields".into());
            }
            validate_fields(&f.fields, true)?;
        } else if !f.fields.is_empty() || f.check.is_some() {
            return Err("Only records accept fields and checks".into());
        }
    }
    Ok(())
}
// Parse a deliberately small CSS subset. Only reconstructed declarations reach the browser.
pub fn tokens(root: &Path, theme: Option<&Theme>) -> Result<Value> {
    let Some(t) = theme else {
        return Ok(Value::Null);
    };
    if !relative(&t.stylesheet) {
        return Err("Invalid theme.stylesheet path".into());
    }
    let css =
        fs::read_to_string(root.join(&t.stylesheet)).map_err(|_| "Missing theme.stylesheet")?;
    let mut variants = json!({});
    for block in css.trim().split_terminator('}') {
        let (selector, body) = block.split_once('{').ok_or("Invalid theme block")?;
        let mode = match selector.trim() {
            ":root" => "light",
            ".dark" => "dark",
            _ => return Err("Expected :root and .dark selectors".into()),
        };
        if !variants[mode].is_null() {
            return Err("Duplicate theme variant".into());
        }
        for declaration in body.split(';').map(str::trim).filter(|s| !s.is_empty()) {
            let (name, value) = declaration
                .split_once(':')
                .ok_or("Invalid theme declaration")?;
            let (name, value) = (name.trim(), value.trim());
            if !matches!(
                name,
                "--color-background-full"
                    | "--color-background-primary-default"
                    | "--color-background-secondary-default"
                    | "--color-text-primary"
                    | "--color-text-secondary"
                    | "--color-text-tertiary"
                    | "--color-separator-border"
                    | "--color-accent-500"
                    | "--color-accent-600"
                    | "--color-accent-700"
            ) || !value.starts_with('#')
                || value.len() != 7
                || !value[1..].bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err("Unsupported theme token or color".into());
            }
            variants[mode][name] = json!(value);
        }
    }
    if !css.trim().ends_with('}') || variants["light"].is_null() || variants["dark"].is_null() {
        return Err("Both theme variants required".into());
    }
    Ok(variants)
}
