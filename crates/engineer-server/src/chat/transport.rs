//! Shared subprocess JSON-line transport and attachment text helpers for chat drivers.

use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::process::ChildStdin;

/// Serializes `val` as a single compact JSON line and flushes it to a runner's `stdin`.
pub(crate) async fn write_json_line(
    stdin: &mut ChildStdin,
    val: &Value,
    driver_label: &str,
) -> Result<(), String> {
    let line = serde_json::to_string(val).map_err(|e| e.to_string())?;
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("Failed writing to {driver_label} stdin: {e}"))?;
    stdin
        .write_all(b"\n")
        .await
        .map_err(|e| format!("Failed writing newline to {driver_label} stdin: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("Failed flushing {driver_label} stdin: {e}"))
}

/// Joins user prompt text with non-inline attachment reference lines.
pub(crate) fn join_prompt_with_attachments(text: &str, extra_refs: &[String]) -> String {
    if extra_refs.is_empty() {
        text.to_string()
    } else if text.trim().is_empty() {
        extra_refs.join("\n")
    } else {
        format!("{text}\n\n{}", extra_refs.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_prompt_and_attachment_refs_cleanly() {
        assert_eq!(join_prompt_with_attachments("hello", &[]), "hello");
        assert_eq!(
            join_prompt_with_attachments("   ", &["[Attachment (a.txt) : /tmp/a.txt]".into()]),
            "[Attachment (a.txt) : /tmp/a.txt]"
        );
        assert_eq!(
            join_prompt_with_attachments(
                "review this",
                &["[Attachment (a.txt) : /tmp/a.txt]".into()]
            ),
            "review this\n\n[Attachment (a.txt) : /tmp/a.txt]"
        );
    }
}
