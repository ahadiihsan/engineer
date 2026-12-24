//! Fingerprints of a submission, so that an approval can name exactly what it approves.

use std::collections::BTreeMap;

use serde_json::Value;
use sha2::{Digest, Sha256};

/// SHA-256 hex digest of an empty byte slice (0 bytes).
const EMPTY_SHA256_HEX: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/// Computes a deterministic SHA-256 `candidate_digest` (`"sha256:<hex>"`) over
/// `(outcome, data, sorted artifact_digests)`.
pub fn compute_candidate_digest(
    outcome: &str,
    data: &BTreeMap<String, Value>,
    artifact_digests: &BTreeMap<String, String>,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"icm-candidate-v1\0");

    update_str(&mut hasher, outcome);

    hasher.update((data.len() as u64).to_be_bytes());
    for (k, v) in data {
        update_str(&mut hasher, k);
        update_json_value(&mut hasher, v);
    }

    // BTreeMap guarantees sorted key order.
    hasher.update((artifact_digests.len() as u64).to_be_bytes());
    for (path, digest) in artifact_digests {
        update_str(&mut hasher, path);
        update_str(&mut hasher, digest);
    }

    let hash = hasher.finalize();
    let mut hex = String::with_capacity(7 + hash.len() * 2);
    hex.push_str("sha256:");
    for byte in hash {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn update_str(hasher: &mut Sha256, s: &str) {
    hasher.update((s.len() as u64).to_be_bytes());
    hasher.update(s.as_bytes());
}

fn update_json_value(hasher: &mut Sha256, value: &Value) {
    match value {
        Value::Null => hasher.update([0u8]),
        Value::Bool(b) => hasher.update([1u8, u8::from(*b)]),
        Value::Number(n) => {
            hasher.update([2u8]);
            update_str(hasher, &n.to_string());
        }
        Value::String(s) => {
            hasher.update([3u8]);
            update_str(hasher, s);
        }
        Value::Array(items) => {
            hasher.update([4u8]);
            hasher.update((items.len() as u64).to_be_bytes());
            for item in items {
                update_json_value(hasher, item);
            }
        }
        Value::Object(map) => {
            hasher.update([5u8]);
            // Sort keys explicitly so digest stays deterministic even if preserve_order is ever enabled.
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(a, _)| *a);
            hasher.update((entries.len() as u64).to_be_bytes());
            for (k, v) in entries {
                update_str(hasher, k);
                update_json_value(hasher, v);
            }
        }
    }
}

pub(super) fn is_empty_digest(digest: &str) -> bool {
    let stripped = digest.strip_prefix("sha256:").unwrap_or(digest);
    stripped.is_empty() || stripped.eq_ignore_ascii_case(EMPTY_SHA256_HEX)
}
