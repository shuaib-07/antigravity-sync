use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub device_id: String,
    pub device_name: String,
    pub token_hash: String,
    pub paired_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingState {
    pub host_id: String,
    pub hostname: String,
    pub devices: HashMap<String, PairedDevice>,
}

#[derive(Debug, Clone)]
pub struct PendingCode {
    pub code: String,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone)]
pub struct RedeemResult {
    pub host_id: String,
    pub hostname: String,
    pub device_id: String,
    pub token: String,
}

pub struct PairingManager {
    pub store_path: PathBuf,
    pub state: PairingState,
    pub active_code: Option<PendingCode>,
}

impl PairingManager {
    pub fn load(antigravity_dir: &Path) -> Self {
        let store_path = antigravity_dir.join("sync_devices.json");
        let hostname = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "Desktop".to_string());

        let mut state = if let Ok(raw) = fs::read_to_string(&store_path) {
            if let Ok(mut parsed) = serde_json::from_str::<PairingState>(&raw) {
                if parsed.host_id.is_empty() {
                    parsed.host_id = Uuid::new_v4().to_string();
                }
                if parsed.hostname.is_empty() {
                    parsed.hostname = hostname.clone();
                }
                parsed
            } else {
                PairingState {
                    host_id: Uuid::new_v4().to_string(),
                    hostname,
                    devices: HashMap::new(),
                }
            }
        } else {
            PairingState {
                host_id: Uuid::new_v4().to_string(),
                hostname,
                devices: HashMap::new(),
            }
        };

        // Deduplicate existing entries with the same device_name, keeping the newest one.
        let mut by_name: HashMap<String, PairedDevice> = HashMap::new();
        for dev in state.devices.into_values() {
            let key = dev.device_name.trim().to_lowercase();
            let replace = by_name
                .get(&key)
                .map(|existing| dev.paired_at > existing.paired_at)
                .unwrap_or(true);
            if replace {
                by_name.insert(key, dev);
            }
        }
        state.devices = by_name
            .into_values()
            .map(|d| (d.device_id.clone(), d))
            .collect();

        let mgr = Self {
            store_path,
            state,
            active_code: None,
        };
        let _ = mgr.save();
        mgr
    }

    pub fn save(&self) -> std::io::Result<()> {
        if let Some(parent) = self.store_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(&self.state)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        fs::write(&self.store_path, json)
    }

    pub fn issue_pairing_code(&mut self, ttl_ms: u64) -> PendingCode {
        let mut rng = rand::thread_rng();
        let num: u32 = rng.gen_range(100_000..1_000_000);
        let code = num.to_string();
        let pending = PendingCode {
            code: code.clone(),
            expires_at_ms: now_ms() + ttl_ms,
        };
        self.active_code = Some(pending.clone());
        pending
    }

    pub fn current_code(&mut self) -> PendingCode {
        let now = now_ms();
        if let Some(ref c) = self.active_code {
            if c.expires_at_ms > now + 5_000 {
                return c.clone();
            }
        }
        self.issue_pairing_code(10 * 60 * 1000)
    }

    pub fn redeem_code(&mut self, code: &str, device_name: &str) -> Result<RedeemResult, String> {
        let pending = self
            .active_code
            .as_ref()
            .ok_or_else(|| "No active pairing code".to_string())?;
        if now_ms() > pending.expires_at_ms {
            self.active_code = None;
            return Err("Pairing code expired".to_string());
        }
        if pending.code != code.trim() {
            return Err("Invalid pairing code".to_string());
        }

        let mut bytes = [0u8; 32];
        rand::thread_rng().fill(&mut bytes);
        let token = hex::encode(bytes);
        let device_id = Uuid::new_v4().to_string();
        let dev_name = if device_name.trim().is_empty() {
            "Android Device".to_string()
        } else {
            device_name.trim().to_string()
        };

        // Replace any previous pairing entry for the same device name so re-pairing doesn't duplicate.
        let dev_key = dev_name.to_lowercase();
        self.state
            .devices
            .retain(|_, d| d.device_name.trim().to_lowercase() != dev_key);

        self.state.devices.insert(
            device_id.clone(),
            PairedDevice {
                device_id: device_id.clone(),
                device_name: dev_name,
                token_hash: sha256_hex(&token),
                paired_at: format!("{}", now_ms()),
            },
        );
        self.active_code = None;
        let _ = self.save();

        Ok(RedeemResult {
            host_id: self.state.host_id.clone(),
            hostname: self.state.hostname.clone(),
            device_id,
            token,
        })
    }

    pub fn verify_token(&self, token: &str) -> bool {
        if token.is_empty() {
            return false;
        }
        let target_hash = sha256_hex(token);
        self.state.devices.values().any(|d| d.token_hash == target_hash)
    }

    pub fn revoke_device(&mut self, device_id: &str) -> bool {
        let removed = self.state.devices.remove(device_id).is_some();
        if removed {
            if let Ok(json) = serde_json::to_string_pretty(&self.state) {
                let _ = fs::write(&self.store_path, json);
            }
        }
        removed
    }

    pub fn build_pairing_uri(&self, lan_url: &str, tailscale_url: &str, code: &str) -> String {
        let mut uri = format!(
            "antigravity-sync://pair?url={}&code={}&name={}",
            urlencoding::encode(lan_url),
            urlencoding::encode(code),
            urlencoding::encode(&self.state.hostname),
        );
        if !tailscale_url.is_empty() {
            uri.push_str("&remote=");
            uri.push_str(&urlencoding::encode(tailscale_url));
        }
        uri
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn test_pairing_lifecycle() {
        let dir = env::temp_dir().join(format!("agy_rs_pair_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let mut mgr = PairingManager::load(&dir);
        let pending = mgr.issue_pairing_code(60_000);
        assert_eq!(pending.code.len(), 6);
        assert!(mgr.verify_token("bad").eq(&false));

        let res = mgr.redeem_code(&pending.code, "Pixel").unwrap();
        assert!(mgr.verify_token(&res.token));

        // Reload from disk and verify persistence
        let mgr2 = PairingManager::load(&dir);
        assert!(mgr2.verify_token(&res.token));
        let _ = fs::remove_dir_all(&dir);
    }
}
