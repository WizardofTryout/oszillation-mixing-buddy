import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type AuthorityMode = 'read_only' | 'propose_only' | 'approved_audition';

export interface McpAuditEntry {
  timestamp: string;
  tool: string;
  authority_mode: AuthorityMode;
  args: Record<string, unknown>;
  is_error: boolean;
  error_summary?: string;
  duration_ms: number;
  audio_uploaded: false;
}

const SENSITIVE_KEYS = /token|secret|password|apikey|api_key|authorization|bearer/i;

export function resolveAuthorityMode(): AuthorityMode {
  const raw = (process.env.OMB_AUTHORITY_MODE ?? 'approved_audition').trim().toLowerCase();
  if (raw === 'read_only' || raw === 'propose_only' || raw === 'approved_audition') {
    return raw;
  }
  return 'approved_audition';
}

export function sanitizeAuditArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.test(k)) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = v.length > 256 ? `${v.slice(0, 256)}...[truncated]` : v;
    } else if (Array.isArray(v)) {
      out[k] = v.length > 32 ? `[Array(${v.length})]` : v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Append-only local JSONL audit log for MPA/TPN v5.3.2 (TS-7.2).
 * Never writes raw audio; records only tool name, sanitized args, status, and timing.
 */
export class McpAuditLogger {
  private readonly logPath: string;

  constructor(customPath?: string) {
    this.logPath =
      customPath ??
      process.env.OMB_AUDIT_LOG_PATH ??
      path.join(os.homedir(), '.mixing-buddy', 'audit', 'mcp-audit.jsonl');
  }

  public getLogPath(): string {
    return this.logPath;
  }

  public record(entry: McpAuditEntry): void {
    try {
      fs.mkdirSync(path.dirname(this.logPath), { recursive: true, mode: 0o700 });
      fs.appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`, {
        encoding: 'utf8',
        mode: 0o600
      });
    } catch (err) {
      console.error('[MCP Audit Warning] Failed to append audit entry:', String(err));
    }
  }
}

/**
 * Simple per-tool sliding-window rate limiter to guard DAW bridges against runaway loops.
 */
export class ToolRateLimiter {
  private readonly hits = new Map<string, number[]>();

  public check(toolName: string, isReadOnly: boolean): boolean {
    const now = Date.now();
    const windowMs = 60_000;
    const limit = isReadOnly ? 300 : 60;
    const prev = (this.hits.get(toolName) ?? []).filter((ts) => now - ts < windowMs);
    if (prev.length >= limit) {
      this.hits.set(toolName, prev);
      return false;
    }
    prev.push(now);
    this.hits.set(toolName, prev);
    return true;
  }
}

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isAllowedLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const hostOnly = hostHeader.trim().toLowerCase().replace(/:\d+$/, '');
  return ALLOWED_LOCAL_HOSTS.has(hostOnly);
}

export function isAllowedLocalOrigin(originHeader: string | undefined): boolean {
  // Non-browser local IPC callers (Rust reqwest / Node fetch) omit Origin.
  if (!originHeader) return true;
  const normalized = originHeader.trim().toLowerCase();
  if (
    normalized === 'tauri://localhost' ||
    normalized === 'http://tauri.localhost' ||
    normalized === 'https://tauri.localhost'
  ) {
    return true;
  }
  try {
    const parsed = new URL(normalized);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      ALLOWED_LOCAL_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}
