//! Schema-driven values for both scalar settings and repeatable records.
use super::*;

impl Field {
    fn validate_value(&self, value: &Value) -> Result<()> {
        let valid = match self.kind.as_str() {
            "text" => value
                .as_str()
                .is_some_and(|s| !s.contains('\0') && (!self.required || !s.trim().is_empty())),
            "boolean" => value.is_boolean(),
            "number" => value.is_number(),
            "secret" => serde_json::from_value::<EncryptedSecret>(value.clone()).is_ok(),
            "choice" => self.choices.iter().any(|x| value == x),
            "workspaces" => value
                .as_array()
                .is_some_and(|a| a.iter().all(Value::is_string)),
            "records" => {
                let rows = value.as_object().ok_or("Expected a map of records")?;
                for (id, row) in rows {
                    if id.is_empty()
                        || !id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                    {
                        return Err("Invalid record id".into());
                    }
                    validate(&self.fields, row.as_object().ok_or("Invalid record")?)?;
                }
                !self.required || !rows.is_empty()
            }
            _ => false,
        };
        if !valid {
            return Err(format!("Invalid value for {}", self.key));
        }
        Ok(())
    }
}

fn validate(fields: &[Field], values: &Values) -> Result<()> {
    for f in fields {
        if let Some(v) = values.get(&f.key) {
            f.validate_value(v)?;
        } else if f.required {
            return Err(format!("{} is required", f.key));
        }
    }
    Ok(())
}

// The browser sends only edited fields. Null explicitly clears a value or deletes a record.
fn merge(global: &Path, fields: &[Field], values: &mut Values, edits: &Values) -> Result<()> {
    for (key, v) in edits {
        let f = fields
            .iter()
            .find(|f| &f.key == key)
            .ok_or("Unknown setting")?;
        if v.is_null() {
            values.remove(key);
            continue;
        }
        match f.kind.as_str() {
            "records" => {
                let rows = values
                    .entry(key.clone())
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .ok_or("Invalid stored records")?;
                for (id, patch) in v.as_object().ok_or("Expected records")? {
                    if patch.is_null() {
                        rows.remove(id);
                        continue;
                    }
                    let row = rows
                        .entry(id.clone())
                        .or_insert_with(|| json!({}))
                        .as_object_mut()
                        .ok_or("Invalid record")?;
                    merge(
                        global,
                        &f.fields,
                        row,
                        patch.as_object().ok_or("Invalid record edit")?,
                    )?;
                }
            }
            "secret" => {
                let plain = v
                    .as_str()
                    .filter(|s| !s.is_empty() && !s.contains('\0'))
                    .ok_or("Expected secret text")?;
                let master = load_or_create_master_key(global).map_err(|_| "Check master.key")?;
                values.insert(
                    key.clone(),
                    json!(encrypt_secret(&master, plain).map_err(|_| "Encryption failed")?),
                );
            }
            _ => {
                values.insert(key.clone(), v.clone());
            }
        }
    }
    validate(fields, values)
}

impl Package {
    pub(super) fn settings(&self, global: &Path, edits: &Values) -> Result<()> {
        let mut values = self.config()?;
        if !master_key_path(global).exists()
            && std::env::var_os("ENGINEER_MASTER_KEY").is_none()
            && values.values().any(contains_secret)
        {
            return Err("Restore master.key before editing encrypted settings".into());
        }
        merge(
            global,
            &self.manifest.contributes.settings,
            &mut values,
            edits,
        )?;
        self.write_settings(&values)
    }
    pub(super) fn write_settings(&self, values: &Values) -> Result<()> {
        validate(&self.manifest.contributes.settings, values)?;
        write_atomic(
            &self.root.join("config.yaml"),
            serde_yaml::to_string(values)
                .map_err(|_| "Invalid settings")?
                .as_bytes(),
        )
        .map_err(|_| "Cannot save settings".into())
    }

    // No key is supplied for UI readback. Unknown fields never cross either boundary.
    pub(super) fn project(
        &self,
        fields: &[Field],
        values: &Values,
        global: Option<&Path>,
        prefix: &str,
    ) -> Result<Values> {
        let mut result = Values::new();
        for f in fields {
            let key = &f.key;
            if f.kind == "secret" && global.is_none() {
                result.insert(key.clone(), json!(values.contains_key(key)));
                continue;
            }
            let Some(v) = values.get(key) else { continue };
            let value = match f.kind.as_str() {
                "records" => {
                    let mut rows = Values::new();
                    for (id, row) in v.as_object().ok_or("Invalid records")? {
                        rows.insert(
                            id.clone(),
                            Value::Object(self.project(
                                &f.fields,
                                row.as_object().ok_or("Invalid record")?,
                                global,
                                &format!("{key}."),
                            )?),
                        );
                    }
                    Value::Object(rows)
                }
                "secret" => {
                    if !self
                        .manifest
                        .permissions
                        .secrets
                        .contains(&format!("{prefix}{key}"))
                    {
                        continue;
                    }
                    let path = global.ok_or("No secret access")?;
                    if !master_key_path(path).exists()
                        && std::env::var_os("ENGINEER_MASTER_KEY").is_none()
                    {
                        return Err("Restore master.key".into());
                    }
                    let master = load_or_create_master_key(path).map_err(|_| "Check master.key")?;
                    json!(decrypt_secret(
                        &master,
                        &serde_json::from_value(v.clone())
                            .map_err(|_| "Invalid encrypted setting")?
                    )
                    .map_err(|_| "Cannot decrypt setting. Restore master.key")?)
                }
                _ => {
                    f.validate_value(v)?;
                    v.clone()
                }
            };
            result.insert(key.clone(), value);
        }
        Ok(result)
    }
    pub(super) fn environment(&self, global: &Path) -> Result<BTreeMap<String, String>> {
        let values = self.config()?;
        let fields = &self.manifest.contributes.settings;
        validate(fields, &values)?;
        let projected = self.project(fields, &values, Some(global), "")?;
        let mut env = BTreeMap::new();
        for (key, v) in projected {
            let text = v
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| v.to_string());
            env.insert(format!("ENGINEER_PLUGIN_{}", key.to_uppercase()), text);
        }
        Ok(env)
    }
}
fn contains_secret(v: &Value) -> bool {
    v.as_object()
        .is_some_and(|m| m.contains_key("ciphertext") || m.values().any(contains_secret))
}
