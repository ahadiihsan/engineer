use engineer_core::citations::CodeCitationSource;
use engineer_core::rag_store::EnrichedSearchHit;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;

use super::{ChatCitation, ChatCitationKind};

pub fn extract_search_hits(tool_name: &str, output: &str) -> Vec<EnrichedSearchHit> {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let is_search_tool = tool_name
        .trim()
        .to_ascii_lowercase()
        .ends_with("search_context_resources");
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    if let Some(SearchResult { hits }) = find_tool_payload(&value, "hits") {
        return hits;
    }
    if is_search_tool {
        if let Some(items) = value.as_array() {
            if let Ok(hits) =
                serde_json::from_value::<Vec<EnrichedSearchHit>>(Value::Array(items.clone()))
            {
                return hits;
            }
        }
    }
    Vec::new()
}

fn find_tool_payload<T: DeserializeOwned>(value: &Value, field: &str) -> Option<T> {
    match value {
        Value::Object(map) => {
            if map.get("isError").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            if map.contains_key(field) {
                return serde_json::from_value(value.clone()).ok();
            }
            [
                "structuredContent",
                "structured_content",
                "result",
                "content",
                "text",
                "output",
            ]
            .into_iter()
            .filter_map(|key| map.get(key))
            .find_map(|inner| find_tool_payload(inner, field))
        }
        Value::Array(items) => items.iter().find_map(|item| find_tool_payload(item, field)),
        Value::String(text) => {
            let parsed = serde_json::from_str::<Value>(text).ok()?;
            find_tool_payload(&parsed, field)
        }
        _ => None,
    }
}

#[derive(Deserialize)]
struct SearchResult {
    hits: Vec<EnrichedSearchHit>,
}

#[derive(Deserialize)]
struct CodeResult {
    citation_marker: String,
    code_source: CodeCitationSource,
}

fn append_citation(existing: &mut Vec<ChatCitation>, mut citation: ChatCitation) -> bool {
    // Explicit markers are safe to reuse when an event is replayed. Legacy search
    // results still consume one position per hit, including repeated sources.
    if let Some(marker) = citation.citation_marker.as_deref() {
        if existing
            .iter()
            .any(|entry| entry.citation_marker.as_deref() == Some(marker))
        {
            return false;
        }
    }
    citation.id = existing.last().map_or(1, |last| last.id + 1);
    citation.normalize();
    existing.push(citation);
    true
}

pub fn collect_tool_citations(existing: &mut Vec<ChatCitation>, name: &str, output: &str) -> bool {
    let hits = extract_search_hits(name, output);
    if !hits.is_empty() {
        return merge_resource_citations(existing, &hits);
    }
    let Ok(value) = serde_json::from_str::<Value>(output) else {
        return false;
    };
    let Some(CodeResult {
        citation_marker,
        code_source,
    }) = find_tool_payload(&value, "code_source")
    else {
        return false;
    };

    let title = code_source.path.clone().unwrap_or_else(|| {
        code_source
            .symbol
            .clone()
            .unwrap_or_else(|| "Code".to_string())
    });
    append_citation(
        existing,
        ChatCitation {
            id: 0,
            citation_marker: Some(citation_marker),
            symbol: code_source.symbol,
            kind: ChatCitationKind::Code,
            title,
            excerpt: code_source.excerpt,
            resource_id: None,
            source_kind: None,
            target_id: None,
            path: code_source.path,
            start_line: code_source.start_line,
            end_line: code_source.end_line,
            score: None,
            resolvable: false,
        },
    )
}

pub fn merge_resource_citations(
    existing: &mut Vec<ChatCitation>,
    hits: &[EnrichedSearchHit],
) -> bool {
    let mut changed = false;
    for hit in hits {
        changed |= append_citation(
            existing,
            ChatCitation {
                id: 0,
                citation_marker: hit.citation_marker.clone(),
                symbol: None,
                kind: ChatCitationKind::Resource,
                title: hit.display_name.clone(),
                excerpt: Some(hit.content.clone()),
                resource_id: Some(hit.resource_id.clone()),
                source_kind: Some(hit.source_kind),
                target_id: hit.target_id.clone(),
                path: Some(hit.path.clone()),
                start_line: u32::try_from(hit.start_line).ok(),
                end_line: u32::try_from(hit.end_line).ok(),
                score: Some(hit.score),
                resolvable: false,
            },
        );
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::rag::ResourceSourceKind;
    use serde_json::json;

    fn sample_hit(resource_id: &str, start_line: usize, end_line: usize) -> EnrichedSearchHit {
        EnrichedSearchHit {
            citation_marker: None,
            resource_id: resource_id.to_string(),
            display_name: "auth-spec.md".to_string(),
            source_kind: ResourceSourceKind::Uploaded,
            target_id: Some("target-1".to_string()),
            path: ".workspace/resources/auth-spec.md".to_string(),
            chunk_index: 0,
            start_line,
            end_line,
            content: "  All endpoints require Bearer tokens.  ".to_string(),
            score: 0.75,
        }
    }

    #[test]
    fn extract_search_hits_matches_tool_suffix_and_parses_hits_payload() {
        let output = serde_json::to_string(&json!({
            "workspace": "ws",
            "query": "oauth",
            "hits": [sample_hit("res-1", 10, 18)]
        }))
        .unwrap();

        let hits = extract_search_hits("mcp__engineer__search_context_resources", &output);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-1");
        assert_eq!(hits[0].display_name, "auth-spec.md");
        assert_eq!(hits[0].start_line, 10);
        assert_eq!(hits[0].end_line, 18);
    }

    #[test]
    fn extract_search_hits_accepts_wrapped_hits_shape_for_non_matching_tool_names() {
        let payload = serde_json::to_string(&json!({
            "hits": [sample_hit("res-2", 1, 3)]
        }))
        .unwrap();
        let wrapped = serde_json::to_string(&json!({
            "content": [{ "type": "text", "text": payload }],
            "isError": false
        }))
        .unwrap();

        let hits = extract_search_hits("some_wrapper_tool", &wrapped);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-2");

        let direct = serde_json::to_string(&json!({
            "hits": [sample_hit("res-3", 2, 4)]
        }))
        .unwrap();
        let hits = extract_search_hits("Search Context Resources", &direct);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-3");

        let nested = serde_json::to_string(&json!({
            "result": { "structuredContent": { "hits": [sample_hit("res-4", 5, 6)] } }
        }))
        .unwrap();
        let hits = extract_search_hits("codex_wrapper", &nested);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].resource_id, "res-4");
    }

    #[test]
    fn extract_search_hits_returns_empty_for_malformed_or_non_matching_outputs() {
        assert!(extract_search_hits("search_context_resources", "").is_empty());
        assert!(extract_search_hits("search_context_resources", "not json").is_empty());
        assert!(extract_search_hits(
            "mcp__engineer__search_context_resources",
            r#"{"error":"boom"}"#
        )
        .is_empty());
        assert!(extract_search_hits(
            "search_context_resources",
            r#"{"hits":[{"resource_id":"missing-fields"}]}"#
        )
        .is_empty());
        assert!(
            extract_search_hits("search_context_resources", r#"{"hits":"not-an-array"}"#)
                .is_empty()
        );
        assert!(extract_search_hits("other_tool", r#"{"query":"hello"}"#).is_empty());
    }

    #[test]
    fn merge_resource_citations_assigns_one_based_ids_and_preserves_overlapping_positions() {
        let mut existing = Vec::new();
        let hits = vec![sample_hit("res-1", 10, 18), sample_hit("res-2", 5, 5)];

        assert!(merge_resource_citations(&mut existing, &hits));
        assert_eq!(existing.len(), 2);
        assert_eq!(existing[0].id, 1);
        assert_eq!(existing[1].id, 2);
        assert_eq!(existing[0].kind, ChatCitationKind::Resource);
        assert_eq!(existing[0].title, "auth-spec.md");
        assert_eq!(existing[0].resource_id.as_deref(), Some("res-1"));
        assert_eq!(existing[0].source_kind, Some(ResourceSourceKind::Uploaded));
        assert_eq!(existing[0].target_id.as_deref(), Some("target-1"));
        assert_eq!(
            existing[0].path.as_deref(),
            Some(".workspace/resources/auth-spec.md")
        );
        assert_eq!(existing[0].start_line, Some(10));
        assert_eq!(existing[0].end_line, Some(18));
        assert_eq!(
            existing[0].excerpt.as_deref(),
            Some("All endpoints require Bearer tokens.")
        );
        assert_eq!(existing[0].score, Some(0.75));
        assert!(existing[0].resolvable);

        let overlapping = [hits[0].clone(), sample_hit("res-3", 30, 40)];
        assert!(merge_resource_citations(&mut existing, &overlapping));
        assert_eq!(existing.len(), 4);
        assert_eq!(existing[2].id, 3);
        assert_eq!(existing[2].resource_id.as_deref(), Some("res-1"));
        assert_eq!(existing[3].id, 4);
        assert_eq!(existing[3].resource_id.as_deref(), Some("res-3"));
    }

    #[test]
    fn merge_resource_citations_normalizes_lines_excerpt_and_resolvable() {
        let mut hit = sample_hit("res-norm", 0, 12);
        hit.content = format!("  {}  ", "x".repeat(450));
        let mut existing = Vec::new();
        assert!(merge_resource_citations(&mut existing, &[hit]));
        let citation = &existing[0];
        assert_eq!(citation.start_line, None);
        assert_eq!(citation.end_line, Some(12));
        let excerpt = citation.excerpt.as_deref().unwrap();
        assert_eq!(excerpt.chars().count(), 400);
        assert!(!excerpt.starts_with(' '));
        assert!(!excerpt.ends_with(' '));
        assert!(citation.resolvable);

        let reversed = sample_hit("res-rev", 20, 5);
        let mut existing_reversed = Vec::new();
        assert!(merge_resource_citations(
            &mut existing_reversed,
            &[reversed]
        ));
        assert_eq!(existing_reversed[0].start_line, Some(20));
        assert_eq!(existing_reversed[0].end_line, Some(20));
        let mut orphan = sample_hit("", 1, 1);
        orphan.resource_id = String::new();
        orphan.path = String::new();
        orphan.target_id = None;
        let mut existing_orphan = Vec::new();
        assert!(merge_resource_citations(&mut existing_orphan, &[orphan]));
        assert!(!existing_orphan[0].resolvable);
    }
}
