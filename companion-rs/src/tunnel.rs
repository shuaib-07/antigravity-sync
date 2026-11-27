use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Default)]
pub struct TunnelState {
    pub running: bool,
    pub public_url: String,
    pub status_text: String,
}

pub struct TunnelManager {
    pub state: Arc<Mutex<TunnelState>>,
    child: Arc<Mutex<Option<Child>>>,
}

impl TunnelManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(TunnelState {
                running: false,
                public_url: String::new(),
                status_text: "Off (LAN only)".to_string(),
            })),
            child: Arc::new(Mutex::new(None)),
        }
    }

    fn bin_path() -> PathBuf {
        let base = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("AntigravitySync");
        let _ = fs::create_dir_all(&base);
        if cfg!(windows) {
            base.join("cloudflared.exe")
        } else {
            base.join("cloudflared")
        }
    }

    pub fn start(&self, local_port: u16) {
        if let Ok(g) = self.state.lock() {
            if g.running {
                return;
            }
        }
        let state = self.state.clone();
        let child_slot = self.child.clone();

        std::thread::spawn(move || {
            let bin = Self::bin_path();
            if !bin.exists() {
                if let Ok(mut g) = state.lock() {
                    g.running = true;
                    g.status_text = "Downloading cloudflared...".to_string();
                }
                let url = if cfg!(windows) {
                    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
                } else {
                    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
                };
                match reqwest::blocking::get(url).and_then(|r| r.bytes()) {
                    Ok(bytes) => {
                        if let Err(e) = fs::write(&bin, &bytes) {
                            if let Ok(mut g) = state.lock() {
                                g.running = false;
                                g.status_text = format!("Save error: {}", e);
                            }
                            return;
                        }
                    }
                    Err(e) => {
                        if let Ok(mut g) = state.lock() {
                            g.running = false;
                            g.status_text = format!("Download failed: {}", e);
                        }
                        return;
                    }
                }
            }

            if let Ok(mut g) = state.lock() {
                g.running = true;
                g.status_text = "Starting tunnel...".to_string();
            }

            let target = format!("http://127.0.0.1:{}", local_port);
            let mut cmd = Command::new(&bin);
            cmd.args(["tunnel", "--url", &target, "--no-autoupdate"])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }

            let Ok(mut child) = cmd.spawn() else {
                if let Ok(mut g) = state.lock() {
                    g.running = false;
                    g.status_text = "Failed to spawn cloudflared".to_string();
                }
                return;
            };

            let stderr = child.stderr.take();
            if let Ok(mut c) = child_slot.lock() {
                *c = Some(child);
            }

            if let Some(err_stream) = stderr {
                let reader = BufReader::new(err_stream);
                for line in reader.lines().flatten() {
                    if let Some(idx) = line.find("https://") {
                        let rest = &line[idx..];
                        if let Some(end) = rest.find(|c: char| c.is_whitespace()) {
                            let cand = &rest[..end];
                            if cand.contains(".trycloudflare.com") {
                                let url_owned = cand.to_string();
                                if let Ok(mut g) = state.lock() {
                                    g.status_text = "Warming up tunnel...".to_string();
                                }
                                let state_probe = state.clone();
                                std::thread::spawn(move || {
                                    let health = format!("{}/health", url_owned);
                                    for _ in 0..30 {
                                        if let Ok(r) = reqwest::blocking::get(&health) {
                                            if r.status().is_success() {
                                                break;
                                            }
                                        }
                                        std::thread::sleep(std::time::Duration::from_millis(500));
                                    }
                                    if let Ok(mut g) = state_probe.lock() {
                                        if g.running {
                                            g.public_url = url_owned;
                                            g.status_text = "Online (Remote Tunnel)".to_string();
                                        }
                                    }
                                });
                            }
                        } else if rest.contains(".trycloudflare.com") {
                            if let Ok(mut g) = state.lock() {
                                g.public_url = rest.trim().to_string();
                                g.status_text = "Online (Remote Tunnel)".to_string();
                            }
                        }
                    }
                }
            }

            if let Ok(mut g) = state.lock() {
                g.running = false;
                g.public_url.clear();
                g.status_text = "Off (LAN only)".to_string();
            }
        });
    }

    pub fn stop(&self) {
        if let Ok(mut c) = self.child.lock() {
            if let Some(mut child) = c.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut g) = self.state.lock() {
            g.running = false;
            g.public_url.clear();
            g.status_text = "Off (LAN only)".to_string();
        }
    }
}
