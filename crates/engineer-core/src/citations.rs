use serde::{Deserialize, Serialize};

pub const CODE_CITATION_PROMPT: &str = "When grounding an answer in code you inspected, call `cite_code` with the absolute file path, relevant line range, and symbol and excerpt when available. Copy the returned citation marker verbatim next to the claim in normal prose.";

#[derive(Debug, Deserialize, Serialize)]
pub struct CodeCitationSource {
    pub path: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub symbol: Option<String>,
    pub excerpt: Option<String>,
}
