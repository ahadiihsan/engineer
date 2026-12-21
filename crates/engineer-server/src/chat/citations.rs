use engineer_core::rag_store::EnrichedSearchHit;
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
    if let Some(hits) = parse_hits_value(&value) {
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

fn parse_hits_value(value: &Value) -> Option<Vec<EnrichedSearchHit>> {
    match value {
        Value::Object(map) => {
            if let Some(hits) = map.get("hits") {
                return serde_json::from_value::<Vec<EnrichedSearchHit>>(hits.clone()).ok();
            }
            for key in [
                "structuredContent",
                "structured_content",
                "result",
                "content",
                "text",
                "output",
            ] {
                if let Some(inner) = map.get(key) {
                    if let Some(hits) = parse_hits_value(inner) {
                        return Some(hits);
                    }
                }
            }
            None
        }
        Value::Array(items) => items.iter().find_map(parse_hits_value),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                let parsed = serde_json::from_str::<Value>(trimmed).ok()?;
                return parse_hits_value(&parsed);
            }
            None
        }
        _ => None,
    }
}

fn citation_key(citation: &ChatCitation) -> (Option<&str>, Option<&str>, Option<u32>, Option<u32>) {
    (
        citation.resource_id.as_deref(),
        citation.path.as_deref(),
        citation.start_line,
        citation.end_line,
    )
}

pub fn merge_resource_citations(
    existing: &mut Vec<ChatCitation>,
    hits: &[EnrichedSearchHit],
) -> bool {
    let mut next_id = existing
        .iter()
        .map(|citation| citation.id)
        .max()
        .unwrap_or(0)
        .saturating_add(1);
    let mut changed = false;
    for hit in hits {
        let mut citation = ChatCitation {
            id: 0,
            kind: ChatCitationKind::Resource,
            title: hit.display_name.clone(),
            excerpt: Some(hit.content.clone()),
            resource_id: Some(hit.resource_id.clone()),
            source_kind: Some(hit.source_kind),
            target_id: hit.target_id.clone(),
            path: Some(hit.path.clone()),
            start_line: u32::try_from(hit.start_line).ok(),
            end_line: u32::try_from(hit.end_line).ok(),
            symbol: None,
            score: Some(hit.score),
            resolvable: false,
        };
        citation.normalize();
        let key = citation_key(&citation);
        if existing
            .iter()
            .any(|existing_citation| citation_key(existing_citation) == key)
        {
            continue;
        }
        citation.id = next_id;
        next_id = next_id.saturating_add(1);
        existing.push(citation);
        changed = true;
    }
    changed
}

#[allow(dead_code)]
pub fn build_code_citation(
    id: u32,
    path: &str,
    start_line: Option<u32>,
    end_line: Option<u32>,
    symbol: Option<&str>,
    excerpt: Option<&str>,
) -> ChatCitation {
    let mut citation = ChatCitation {
        id,
        kind: ChatCitationKind::Code,
        title: path.to_string(),
        excerpt: excerpt.map(str::to_string),
        resource_id: None,
        source_kind: None,
        target_id: None,
        path: Some(path.to_string()),
        start_line,
        end_line,
        symbol: symbol
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        score: None,
        resolvable: false,
    };
    citation.normalize();
    citation
}

#[cfg(test)]
mod tests {
    use super::*;
    use engineer_core::rag::ResourceSourceKind;
    use serde_json::json;

    fn sample_hit(resource_id: &str, start_line: usize, end_line: usize) -> EnrichedSearchHit {
        EnrichedSearchHit {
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
    fn merge_resource_citations_assigns_one_based_ids_and_deduplicates() {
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

        assert!(!merge_resource_citations(&mut existing, &hits));

        let mut with_new = hits.clone();
        with_new.push(sample_hit("res-3", 30, 40));
        assert!(merge_resource_citations(&mut existing, &with_new));
        assert_eq!(existing.len(), 3);
        assert_eq!(existing[2].id, 3);
        assert_eq!(existing[2].resource_id.as_deref(), Some("res-3"));

        let duplicate_batch = vec![sample_hit("res-4", 1, 2), sample_hit("res-4", 1, 2)];
        let mut batch_existing = Vec::new();
        assert!(merge_resource_citations(
            &mut batch_existing,
            &duplicate_batch
        ));
        assert_eq!(batch_existing.len(), 1);
        assert_eq!(batch_existing[0].id, 1);

        let mut different_path = sample_hit("res-1", 10, 18);
        different_path.path = ".workspace/resources/other.md".to_string();
        assert!(merge_resource_citations(&mut existing, &[different_path]));
        assert_eq!(existing.len(), 4);
        assert_eq!(existing[3].id, 4);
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

        let mut reversed = sample_hit("res-rev", 20, 5);
        let mut existing_reversed = Vec::new();
        assert!(merge_resource_citations(
            &mut existing_reversed,
            &[reversed.clone()]
        ));
        assert_eq!(existing_reversed[0].start_line, Some(20));
        assert_eq!(existing_reversed[0].end_line, Some(20));
        assert!(!merge_resource_citations(
            &mut existing_reversed,
            &[reversed.clone()]
        ));
        reversed.start_line = 20;
        reversed.end_line = 20;
        assert!(!merge_resource_citations(
            &mut existing_reversed,
            &[reversed]
        ));

        let mut orphan = sample_hit("", 1, 1);
        orphan.resource_id = String::new();
        orphan.path = String::new();
        orphan.target_id = None;
        let mut existing_orphan = Vec::new();
        assert!(merge_resource_citations(&mut existing_orphan, &[orphan]));
        assert!(!existing_orphan[0].resolvable);
    }

    #[test]
    fn build_code_citation_normalizes_path_range_symbol_and_excerpt() {
        let citation = build_code_citation(
            2,
            "src/auth.rs",
            Some(42),
            Some(50),
            Some("verify_token"),
            Some("  fn verify_token() {}  "),
        );
        assert_eq!(citation.id, 2);
        assert_eq!(citation.kind, ChatCitationKind::Code);
        assert_eq!(citation.title, "src/auth.rs");
        assert_eq!(citation.path.as_deref(), Some("src/auth.rs"));
        assert_eq!(citation.start_line, Some(42));
        assert_eq!(citation.end_line, Some(50));
        assert_eq!(citation.symbol.as_deref(), Some("verify_token"));
        assert_eq!(citation.excerpt.as_deref(), Some("fn verify_token() {}"));
        assert!(citation.resolvable);
        assert_eq!(citation.resource_id, None);
        assert_eq!(citation.source_kind, None);

        let normalized = build_code_citation(3, "src/lib.rs", Some(10), Some(4), None, Some("   "));
        assert_eq!(normalized.start_line, Some(10));
        assert_eq!(normalized.end_line, Some(10));
        assert_eq!(normalized.symbol, None);
        assert_eq!(normalized.excerpt, None);

        let zero = build_code_citation(4, "src/lib.rs", Some(0), Some(7), Some("  "), None);
        assert_eq!(zero.start_line, None);
        assert_eq!(zero.end_line, Some(7));
        assert_eq!(zero.symbol, None);
    }
}
