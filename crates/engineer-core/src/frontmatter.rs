use std::path::Path;

use serde::{de::DeserializeOwned, Serialize};

use crate::error::{EngineerError, Result};

/// A Markdown document with a typed YAML frontmatter header and preserved body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Document<T> {
    pub meta: T,
    pub body: String,
}

impl<T> Document<T>
where
    T: DeserializeOwned + Serialize,
{
    /// Parses a YAML-frontmatter Markdown string.
    pub fn parse(raw: &str, path: &Path) -> Result<Self> {
        let normalized = raw.replace("\r\n", "\n");
        let rest = normalized
            .strip_prefix("---\n")
            .ok_or_else(|| EngineerError::Frontmatter {
                path: path.to_path_buf(),
                reason: "missing opening `---` frontmatter delimiter".to_string(),
            })?;

        let (yaml_part, body) = rest
            .split_once("\n---\n")
            .or_else(|| rest.strip_suffix("\n---").map(|y| (y, "")))
            .ok_or_else(|| EngineerError::Frontmatter {
                path: path.to_path_buf(),
                reason: "missing closing `---` frontmatter delimiter".to_string(),
            })?;

        let meta: T =
            serde_yaml::from_str(yaml_part).map_err(|error| EngineerError::Frontmatter {
                path: path.to_path_buf(),
                reason: error.to_string(),
            })?;
        Ok(Self {
            meta,
            body: body.to_string(),
        })
    }

    /// Reads and parses a frontmatter Markdown file from disk.
    pub fn read_from(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path).map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        Self::parse(&raw, path)
    }

    /// Serializes the document back to `---` YAML frontmatter + Markdown body.
    pub fn render(&self) -> Result<String> {
        let yaml = serde_yaml::to_string(&self.meta)?;
        let yaml_trimmed = yaml.trim_end_matches('\n');
        if self.body.is_empty() {
            Ok(format!("---\n{yaml_trimmed}\n---\n"))
        } else {
            Ok(format!("---\n{yaml_trimmed}\n---\n{}", self.body))
        }
    }

    /// Writes the serialized document to disk.
    pub fn write_to(&self, path: &Path) -> Result<()> {
        let content = self.render()?;
        crate::config::write_document(path, content.as_bytes())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Debug, Serialize, Deserialize, PartialEq)]
    struct Sample {
        id: String,
        stage: String,
    }

    #[test]
    fn roundtrip_preserves_markdown_body() {
        let input = "---\nid: FEAT-1\nstage: brief\n---\n\n# Title\n\nBody text.\n";
        let doc = Document::<Sample>::parse(input, Path::new("README.md")).unwrap();
        assert_eq!(doc.meta.id, "FEAT-1");
        assert_eq!(doc.body, "\n# Title\n\nBody text.\n");

        let rendered = doc.render().unwrap();
        let reparsed = Document::<Sample>::parse(&rendered, Path::new("README.md")).unwrap();
        assert_eq!(reparsed, doc);
    }

    #[test]
    fn a_read_only_file_is_not_replaced() {
        let tmp = tempfile::TempDir::new().unwrap();
        let path = tmp.path().join("README.md");
        std::fs::write(&path, "mine").unwrap();
        let mut permissions = std::fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&path, permissions).unwrap();

        assert!(crate::config::write_document(&path, b"other").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_gets_the_usual_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::TempDir::new().unwrap();
        let usual = tmp.path().join("usual.md");
        let saved = tmp.path().join("saved.md");
        std::fs::write(&usual, "").unwrap();
        Document::<Sample>::parse("---\nid: FEAT-1\nstage: brief\n---\n", &saved)
            .unwrap()
            .write_to(&saved)
            .unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode();
        assert_eq!(mode(&saved), mode(&usual));
    }

    #[test]
    fn saving_never_exposes_a_half_written_file() {
        use std::io::Read;

        let tmp = tempfile::TempDir::new().unwrap();
        let path = tmp.path().join("README.md");
        let mut doc =
            Document::<Sample>::parse("---\nid: FEAT-1\nstage: brief\n---\nOld\n", &path).unwrap();
        doc.write_to(&path).unwrap();
        let mut reader = std::fs::File::open(&path).unwrap();

        doc.body = "New\n".to_string();
        doc.write_to(&path).unwrap();

        // Someone who opened the file before the save still reads the complete old one.
        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert!(seen.ends_with("Old\n"), "{seen}");
        assert!(std::fs::read_to_string(&path).unwrap().ends_with("New\n"));
    }
}
