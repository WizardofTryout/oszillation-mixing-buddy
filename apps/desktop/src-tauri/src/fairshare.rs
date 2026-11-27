// fairshare.rs: Oszillation Fair-Share Origin Detection, Hardware-UUID Hash & Points Status
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
#[cfg(target_os = "macos")]
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;

const HARDWARE_HASH_SALT: &str = "OSZILLATION-MIXING-BUDDY-V1-HW-SALT-2026";
const FAIRSHARE_BASE_URL: &str = "https://mixing.oszillation-studio.de";

/// Hardcoded Oszillation Mixing Buddy Ed25519 Public Key (32 bytes, separate from PlugDeck)
/// Hex:    74c8e106b5d8a966b83440cbde651b1edd8491c25806573c0e720ad5f7276c71
/// Base64: dMjhBrXYqWa4NEDL3mUbHt2EkcJYBlc8DnIK1fcnbHE=
pub const MIXING_BUDDY_ED25519_PUBLIC_KEY: [u8; 32] = [
    0x74, 0xc8, 0xe1, 0x06, 0xb5, 0xd8, 0xa9, 0x66,
    0xb8, 0x34, 0x40, 0xcb, 0xde, 0x65, 0x1b, 0x1e,
    0xdd, 0x84, 0x91, 0xc2, 0x58, 0x06, 0x57, 0x3c,
    0x0e, 0x72, 0x0a, 0xd5, 0xf7, 0x27, 0x6c, 0x71,
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FairShareLocalState {
    pub personal_share_id: Option<String>,
    pub initial_referrer_share_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FairShareTierCounts {
    pub tier1: u32,
    pub tier2: u32,
    pub tier3: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FairShareStatus {
    pub share_id: String,
    pub share_link: String,
    pub installer_filename: String,
    pub available_points: u64,
    pub pending_points: u64,
    pub tier_counts: FairShareTierCounts,
    pub initial_referrer_share_id: Option<String>,
    pub online_synced: bool,
    pub edition: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FairShareRedeemResult {
    pub success: bool,
    pub message: String,
    pub remaining_points: Option<u64>,
}

pub fn compute_hardware_uuid_hash() -> String {
    #[cfg(target_os = "macos")]
    let raw_uuid = read_macos_ioplatform_uuid().unwrap_or_else(|| "FALLBACK-LOCAL-MAC-UUID".to_string());

    #[cfg(target_os = "windows")]
    let raw_uuid = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "FALLBACK-LOCAL-WIN-UUID".to_string());

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let raw_uuid = "FALLBACK-LOCAL-GENERIC-UUID".to_string();

    hash_hardware_uuid(&raw_uuid)
}

pub fn hash_hardware_uuid(raw_uuid: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(HARDWARE_HASH_SALT.as_bytes());
    hasher.update(b":");
    hasher.update(raw_uuid.trim().as_bytes());
    let digest = hasher.finalize();
    bytes_to_hex(&digest)
}

pub fn derive_personal_share_id(hw_hash: &str) -> String {
    hw_hash
        .chars()
        .take(6)
        .collect::<String>()
        .to_ascii_uppercase()
}

pub fn extract_share_id_from_filename(filename: &str) -> Option<String> {
    let upper = filename.to_ascii_uppercase();
    for prefix in ["[SHARE-ID-", "[SHARE-"] {
        if let Some(start_idx) = upper.find(prefix) {
            let after = &upper[start_idx + prefix.len()..];
            if let Some(end_idx) = after.find(']') {
                let candidate = after[..end_idx].trim();
                if (4..=12).contains(&candidate.len())
                    && candidate.chars().all(|c| c.is_ascii_alphanumeric())
                {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

/// Automatically detects a referrer SHARE-ID on first launch from:
/// 1. macOS extended attribute `com.oszillation.fairshare.id`
/// 2. Executable / app bundle / parent volume name (`*[SHARE-XXXXXX]*`)
/// 3. User Downloads directory or `/Volumes`
pub fn detect_fairshare_origin() -> Option<String> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(name) = exe.file_name().and_then(|n| n.to_str()) {
            if let Some(id) = extract_share_id_from_filename(name) {
                return Some(id);
            }
        }

        #[cfg(target_os = "macos")]
        if let Some(app_bundle) = exe.parent().and_then(|m| m.parent()).and_then(|c| c.parent()) {
            if let Some(id) = read_xattr_share_id(app_bundle) {
                return Some(id);
            }
            if let Some(name) = app_bundle.file_name().and_then(|n| n.to_str()) {
                if let Some(id) = extract_share_id_from_filename(name) {
                    return Some(id);
                }
            }
            if let Some(vol) = app_bundle.parent() {
                if let Some(vol_name) = vol.file_name().and_then(|n| n.to_str()) {
                    if let Some(id) = extract_share_id_from_filename(vol_name) {
                        return Some(id);
                    }
                }
            }
        }
    }

    let mut search_dirs = Vec::new();
    #[cfg(target_os = "macos")]
    search_dirs.push(PathBuf::from("/Volumes"));

    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        search_dirs.push(PathBuf::from(home).join("Downloads"));
    }

    for dir in search_dirs {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Some(fname) = entry.file_name().to_str() {
                    if let Some(id) = extract_share_id_from_filename(fname) {
                        return Some(id);
                    }
                }
            }
        }
    }

    None
}

pub fn compute_points_from_json(val: &serde_json::Value, key_prefix: &str) -> u64 {
    if let Some(pts) = val.get(format!("{key_prefix}_points")).and_then(|v| v.as_u64()) {
        return pts;
    }
    if let Some(cents) = val.get(format!("{key_prefix}_cents")).and_then(|v| v.as_u64()) {
        return cents / 10;
    }
    if let Some(eur) = val.get(format!("{key_prefix}_eur")).and_then(|v| v.as_f64()) {
        return (eur * 10.0).round().max(0.0) as u64;
    }
    0
}

fn state_file_path() -> Option<PathBuf> {
    let home = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).ok()?;
    Some(PathBuf::from(home).join(".mixing-buddy").join("fairshare.json"))
}

fn load_or_init_local_state(hw_hash: &str) -> FairShareLocalState {
    let mut state = state_file_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<FairShareLocalState>(&raw).ok())
        .unwrap_or_default();

    let mut dirty = false;
    if state.personal_share_id.is_none() {
        state.personal_share_id = Some(derive_personal_share_id(hw_hash));
        dirty = true;
    }
    if state.initial_referrer_share_id.is_none() {
        if let Some(detected) = detect_fairshare_origin() {
            if state.personal_share_id.as_deref() != Some(detected.as_str()) {
                state.initial_referrer_share_id = Some(detected);
                dirty = true;
            }
        }
    }

    if dirty {
        if let Some(path) = state_file_path() {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string_pretty(&state) {
                let _ = fs::write(path, json);
            }
        }
    }

    state
}

#[tauri::command]
pub async fn get_fairshare_status(edition: Option<String>) -> Result<FairShareStatus, String> {
    let hw_hash = compute_hardware_uuid_hash();
    let local = load_or_init_local_state(&hw_hash);
    let share_id = local
        .personal_share_id
        .unwrap_or_else(|| derive_personal_share_id(&hw_hash));

    let installer_filename = if cfg!(target_os = "windows") {
        format!("Oszillation-Mixing-Buddy-[SHARE-{share_id}].exe")
    } else {
        format!("Oszillation-Mixing-Buddy-[SHARE-{share_id}].dmg")
    };
    let share_link = format!("{FAIRSHARE_BASE_URL}/get/{share_id}");
    let edition_str = edition.unwrap_or_else(|| "PRO".to_string());

    let endpoint = format!(
        "{FAIRSHARE_BASE_URL}/api/v1/fairshare/status.php?share_id={share_id}&hw={hw_hash}"
    );

    if let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .build()
    {
        if let Ok(resp) = client.get(&endpoint).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let available_points = compute_points_from_json(&json, "available");
                    let pending_points = compute_points_from_json(&json, "pending");
                    let tier1 = json.pointer("/tier_counts/tier1").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let tier2 = json.pointer("/tier_counts/tier2").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let tier3 = json.pointer("/tier_counts/tier3").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let server_share_id = json
                        .get("share_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&share_id)
                        .to_string();

                    return Ok(FairShareStatus {
                        share_id: server_share_id.clone(),
                        share_link: format!("{FAIRSHARE_BASE_URL}/get/{server_share_id}"),
                        installer_filename,
                        available_points,
                        pending_points,
                        tier_counts: FairShareTierCounts { tier1, tier2, tier3 },
                        initial_referrer_share_id: local.initial_referrer_share_id,
                        online_synced: true,
                        edition: edition_str,
                    });
                }
            }
        }
    }

    Ok(FairShareStatus {
        share_id,
        share_link,
        installer_filename,
        available_points: 0,
        pending_points: 0,
        tier_counts: FairShareTierCounts {
            tier1: 0,
            tier2: 0,
            tier3: 0,
        },
        initial_referrer_share_id: local.initial_referrer_share_id,
        online_synced: false,
        edition: edition_str,
    })
}

#[tauri::command]
pub async fn redeem_fairshare_points(reward_type: String) -> Result<FairShareRedeemResult, String> {
    let hw_hash = compute_hardware_uuid_hash();
    let local = load_or_init_local_state(&hw_hash);
    let share_id = local
        .personal_share_id
        .unwrap_or_else(|| derive_personal_share_id(&hw_hash));

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .map_err(|e| e.to_string())?;

    let payload = serde_json::json!({
        "share_id": share_id,
        "hardware_uuid_hash": hw_hash,
        "reward_type": reward_type,
        "product": "mixing-buddy"
    });

    let endpoint = format!("{FAIRSHARE_BASE_URL}/api/v1/fairshare/redeem.php");
    match client.post(&endpoint).json(&payload).send().await {
        Ok(resp) if resp.status().is_success() => {
            let body: serde_json::Value = resp.json().await.unwrap_or_default();
            Ok(FairShareRedeemResult {
                success: body.get("success").and_then(|v| v.as_bool()).unwrap_or(true),
                message: body
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Fair-Share Punkte erfolgreich eingelöst.")
                    .to_string(),
                remaining_points: body.get("remaining_points").and_then(|v| v.as_u64()),
            })
        }
        Ok(resp) => {
            let status = resp.status();
            Err(format!(
                "Einlösung derzeit nicht möglich (Server-Status {status}). Bitte später erneut versuchen."
            ))
        }
        Err(_) => Err(
            "Fair-Share Server derzeit offline oder im Air-Gapped-Modus nicht erreichbar.".to_string(),
        ),
    }
}

#[cfg(target_os = "macos")]
fn read_macos_ioplatform_uuid() -> Option<String> {
    let output = Command::new("ioreg")
        .args(["-rd1", "-c", "IOPlatformExpertDevice"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        if line.contains("IOPlatformUUID") {
            if let Some(eq_pos) = line.find('=') {
                let rhs = line[eq_pos + 1..].trim().trim_matches('"');
                if !rhs.is_empty() {
                    return Some(rhs.to_string());
                }
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn read_xattr_share_id(path: &Path) -> Option<String> {
    for attr in ["com.oszillation.fairshare.id", "com.oszillation.fairshare.chain"] {
        if let Ok(out) = Command::new("xattr").args(["-p", attr]).arg(path).output() {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout).trim().to_ascii_uppercase();
                let token = raw.split(',').next().unwrap_or(&raw).trim();
                if (4..=12).contains(&token.len()) && token.chars().all(|c| c.is_ascii_alphanumeric()) {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
}

fn bytes_to_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_share_id_from_mixing_buddy_installer() {
        assert_eq!(
            extract_share_id_from_filename("Oszillation-Mixing-Buddy-v1.0-[SHARE-A8F2K9].dmg"),
            Some("A8F2K9".to_string())
        );
        assert_eq!(
            extract_share_id_from_filename("Oszillation-Mixing-Buddy-[SHARE-ID-M4X9].exe"),
            Some("M4X9".to_string())
        );
        assert_eq!(
            extract_share_id_from_filename("Oszillation-Mixing-Buddy-v1.0.dmg"),
            None
        );
    }

    #[test]
    fn test_derive_personal_share_id_deterministic() {
        let h1 = hash_hardware_uuid("TEST-STUDIO-UUID-001");
        let h2 = hash_hardware_uuid("TEST-STUDIO-UUID-001");
        assert_eq!(h1, h2);
        let sid = derive_personal_share_id(&h1);
        assert_eq!(sid.len(), 6);
        assert!(sid.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
    }

    #[test]
    fn test_compute_points_backwards_compatible() {
        assert_eq!(
            compute_points_from_json(&serde_json::json!({"available_points": 320}), "available"),
            320
        );
        assert_eq!(
            compute_points_from_json(&serde_json::json!({"available_cents": 2900}), "available"),
            290
        );
        assert_eq!(
            compute_points_from_json(&serde_json::json!({"pending_eur": 15.0}), "pending"),
            150
        );
    }

    #[test]
    fn test_mixing_buddy_ed25519_public_key_matches_handoff() {
        assert_eq!(
            bytes_to_hex(&MIXING_BUDDY_ED25519_PUBLIC_KEY),
            "74c8e106b5d8a966b83440cbde651b1edd8491c25806573c0e720ad5f7276c71"
        );
    }
}
