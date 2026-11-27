# Security Architecture & AI Model Card — Oszillation Mixing Buddy

**Version:** 0.9.5  
**Compliance Alignment:** MPA Content Security Best Practices v5.3.2 & AI Supplemental v1.0 (TS-7.1 – TS-7.6)  
**MCP Specification:** Dual-Era (`2026-07-28` + `2025-11-25`) via `@modelcontextprotocol/server@^2.4.0`

---

## 1. Zero-Audio-Firewall & Data Perimeter
- **No Raw Audio Uploads (`audio_uploaded: false`):** All ITU-R BS.1770-4 loudness metering, True Peak, Stereo Correlation, and 32-/128-band FFT spectral analyses run 100 % locally inside the JUCE AU/VST3 satellite plugin (`MixingBuddyMeter`) and the Tauri v2 Desktop Companion.
- **Air-Gapped Studio Profile:** When paired with a local Ollama runtime on Apple Silicon, zero bytes of audio, track metadata, or prompts leave the workstation.
- **BYOK Cloud Models (Optional):** When an engineer explicitly supplies their own API key (Anthropic / Google Gemini / OpenAI), only compact numeric telemetry vectors and text prompts are transmitted.

## 2. MCP Server Governance & Hardening (`packages/mcp-server`)
- **Per-Connection Factory Pattern:** Every connection receives a dedicated `McpServer` instance (`createServer()`), preventing cross-client state leakage (`CVE-2026-111770`, `CVE-2026-25536`).
- **Transport Hardening:**
  - Primary transport is local `stdio` (`serveStdio`, OS process boundary, no HTTP OAuth required per MCP spec).
  - Deprecated legacy `SSEServerTransport` has been removed.
  - Local AX-Bridge HTTP endpoint (`127.0.0.1:48124`) enforces strict loopback binding, `Host` and `Origin` header validation (HTTP `403` against DNS rebinding / `CVE-2025-66414`), and `application/json` content-type checks.
- **Scoped Authority (`OMB_AUTHORITY_MODE`):**
  - `read_only`: Allows only non-mutating inspection tools (`get_project_info`, `get_mix_telemetry`, `list_tracks`, `inspect_plugin_parameters`).
  - `propose_only`: Adds Human-in-the-Loop proposal and restore cards (`propose_mix_adjustment`, `match_reference_spectrum`, `restore_previous_action`, `set_active_skill`).
  - `approved_audition` *(default)*: Enables reversible DAW control guarded by the **Acoustic Shock Shield** (master ≤ 0 dB, track ≤ +6 dB, max +3 dB boost per step).
- **Tool Annotations & Reversibility:** All 15 tools declare explicit `ToolAnnotations` (`readOnlyHint`, `destructiveHint: false`, `idempotentHint`, `openWorldHint: false`). No tool executes arbitrary shell commands or deletes user files.

## 3. Audit Trail (MPA/TPN TS-7.2)
- Every MCP tool invocation is appended locally to `~/.mixing-buddy/audit/mcp-audit.jsonl` (file mode `0600`, directory mode `0700`, configurable via `OMB_AUDIT_LOG_PATH`).
- Logged fields: ISO-8601 `timestamp`, `tool`, `authority_mode`, sanitized `args` (secrets redacted), `is_error`, `duration_ms`, and `audio_uploaded: false`.
