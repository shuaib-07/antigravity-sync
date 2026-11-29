#[cfg(windows)]
pub fn is_autostart_enabled() -> bool {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
        let val: Result<String, _> = key.get_value("AntigravitySync");
        return val.is_ok();
    }
    false
}

#[cfg(windows)]
pub fn set_autostart(enabled: bool) -> Result<(), String> {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .map_err(|e| e.to_string())?;
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let val = format!("\"{}\"", exe.display());
        key.set_value("AntigravitySync", &val)
            .map_err(|e| e.to_string())?;
    } else {
        let _ = key.delete_value("AntigravitySync");
    }
    Ok(())
}

#[cfg(windows)]
pub fn is_tailscale_installed() -> bool {
    std::path::Path::new("C:\\Program Files\\Tailscale\\tailscale-ipn.exe").exists()
        || std::path::Path::new("C:\\Program Files\\Tailscale\\tailscale.exe").exists()
}

#[cfg(windows)]
pub fn is_tailscale_autostart_enabled() -> bool {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
        if key.get_value::<String, _>("Tailscale").is_ok() {
            return true;
        }
        if key.get_value::<String, _>("Tailscale IPN").is_ok() {
            return true;
        }
    }
    false
}

#[cfg(windows)]
pub fn set_tailscale_autostart(enabled: bool) -> Result<(), String> {
    use winreg::enums::*;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .map_err(|e| e.to_string())?;
    if enabled {
        let path = if std::path::Path::new("C:\\Program Files\\Tailscale\\tailscale-ipn.exe").exists() {
            "\"C:\\Program Files\\Tailscale\\tailscale-ipn.exe\""
        } else if std::path::Path::new("C:\\Program Files\\Tailscale\\tailscale.exe").exists() {
            "\"C:\\Program Files\\Tailscale\\tailscale.exe\""
        } else {
            return Err("Tailscale installation not found in Program Files".to_string());
        };
        key.set_value("Tailscale", &path)
            .map_err(|e| e.to_string())?;
    } else {
        let _ = key.delete_value("Tailscale");
        let _ = key.delete_value("Tailscale IPN");
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn is_autostart_enabled() -> bool {
    false
}

#[cfg(not(windows))]
pub fn set_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn is_tailscale_installed() -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_tailscale_autostart_enabled() -> bool {
    false
}

#[cfg(not(windows))]
pub fn set_tailscale_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}
