use serde::Serialize;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptEntry {
    pub id: String,
    pub role: String,
    pub text: String,
    pub status: String,
    pub timestamp: String,
    pub step_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptDelta {
    pub entries: Vec<TranscriptEntry>,
    pub next_offset: u64,
}

pub fn transcript_path(antigravity_dir: &Path, conv_id: &str) -> PathBuf {
    antigravity_dir
        .join("brain")
        .join(conv_id)
        .join(".system_generated")
        .join("logs")
        .join("transcript.jsonl")
}

pub fn clean_user_content(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if let Some(start) = s.find("<USER_REQUEST>") {
        let after = &s[start + "<USER_REQUEST>".len()..];
        if let Some(end) = after.find("</USER_REQUEST>") {
            s = after[..end].trim().to_string();
        }
    }
    if let Some(idx) = s.find("<ADDITIONAL_METADATA>") {
        s = s[..idx].trim().to_string();
    }
    s
}

pub fn read_transcript_delta(antigravity_dir: &Path, conv_id: &str, offset: u64) -> TranscriptDelta {
    let path = transcript_path(antigravity_dir, conv_id);
    let mut file = match File::open(&path) {
        Ok(f) => f,
        Err(_) => {
            return TranscriptDelta {
                entries: Vec::new(),
                next_offset: offset,
            }
        }
    };

    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    if size <= offset {
        return TranscriptDelta {
            entries: Vec::new(),
            next_offset: offset,
        };
    }

    if file.seek(SeekFrom::Start(offset)).is_err() {
        return TranscriptDelta {
            entries: Vec::new(),
            next_offset: offset,
        };
    }

    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return TranscriptDelta {
            entries: Vec::new(),
            next_offset: offset,
        };
    }

    let last_nl = match buf.iter().rposition(|&b| b == b'\n') {
        Some(pos) => pos,
        None => {
            return TranscriptDelta {
                entries: Vec::new(),
                next_offset: offset,
            }
        }
    };

    let complete = String::from_utf8_lossy(&buf[..=last_nl]);
    let mut entries = Vec::new();

    for (idx, line) in complete.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let role_raw = obj
            .get("role")
            .and_then(|v| v.as_str())
            .unwrap_or("assistant");
        let role = if role_raw == "user" {
            "user".to_string()
        } else {
            "assistant".to_string()
        };
        let raw_text = obj
            .get("content")
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("text").and_then(|v| v.as_str()))
            .unwrap_or("");
        let text = if role == "user" {
            clean_user_content(raw_text)
        } else {
            raw_text.trim().to_string()
        };
        if text.is_empty() {
            continue;
        }
        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("line-{}-{}", offset, idx));
        let timestamp = obj
            .get("timestamp")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        entries.push(TranscriptEntry {
            id,
            role: role.clone(),
            text,
            status: "done".to_string(),
            timestamp,
            step_type: if role == "user" { "user" } else { "assistant" }.to_string(),
        });
    }

    TranscriptDelta {
        entries,
        next_offset: offset + (last_nl as u64) + 1,
    }
}
