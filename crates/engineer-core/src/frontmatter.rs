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
        std::fs::write(path, content).map_err(|source| EngineerError::Io {
            path: path.to_path_buf(),
            source,
        })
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
}
