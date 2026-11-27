import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, type StdioServerHandle } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';
import { MixingToolHandlers } from './handlers.js';
import {
  McpAuditLogger,
  ToolRateLimiter,
  isAllowedLocalOrigin,
  isAllowedLoopbackHost,
  resolveAuthorityMode,
  sanitizeAuditArgs,
  type AuthorityMode
} from './audit.js';
import {
  AuditionRegionSchema,
  ExecuteMixAdjustmentSchema,
  GetMixTelemetrySchema,
  GetProjectInfoSchema,
  LearnPluginSchema,
  ListTracksSchema,
  LoadPluginSchema,
  MatchReferenceSpectrumSchema,
  ProposeMixAdjustmentSchema,
  RestorePreviousActionSchema,
  RouteSendSchema,
  RouteSidechainSchema,
  SelectTrackSchema,
  SetActiveSkillSchema,
  SetFolderStateSchema
} from './tools.js';

export interface ServerOptions {
  port?: number;
  host?: string;
}

export interface ToolAnnotationMeta {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface RegisteredToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject<z.ZodRawShape>;
  annotations: ToolAnnotationMeta;
  requiresAuthority: AuthorityMode;
  invoke: (args: Record<string, unknown>) => Promise<unknown>;
}

const AUTHORITY_RANK: Record<AuthorityMode, number> = {
  read_only: 0,
  propose_only: 1,
  approved_audition: 2
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_AX_BRIDGE_BIN = path.resolve(__dirname, '../../daw-adapters/bin/logic-ax-bridge');

export class MixingBuddyMCPServer {
  private readonly handlers: MixingToolHandlers;
  private readonly auditLogger: McpAuditLogger;
  private readonly rateLimiter: ToolRateLimiter;
  private readonly authorityMode: AuthorityMode;
  private stdioHandle?: StdioServerHandle;
  private httpServer?: http.Server;

  constructor(
    handlers?: MixingToolHandlers,
    auditLogger?: McpAuditLogger,
    authorityMode?: AuthorityMode
  ) {
    this.handlers = handlers ?? new MixingToolHandlers();
    this.auditLogger = auditLogger ?? new McpAuditLogger();
    this.rateLimiter = new ToolRateLimiter();
    this.authorityMode = authorityMode ?? resolveAuthorityMode();
  }

  public getHandlers(): MixingToolHandlers {
    return this.handlers;
  }

  /**
   * Returns all 15 tool specifications in deterministic alphabetical order
   * for LLM prompt-caching stability (MCP 2026-07-28 SEP-2549).
   */
  public getToolSpecs(): RegisteredToolSpec[] {
    const specs: RegisteredToolSpec[] = [
      {
        name: 'apply_mix_parameters',
        title: 'Apply Mix Parameters',
        description:
          'Applies reversible, approved parameter adjustments (fader, pan, EQ, dynamics) in Logic Pro, Nuendo, or Cubase through the Acoustic Shock Shield (master <= 0 dB, track <= +6 dB, max +3 dB boost per step). No shell or arbitrary code execution; fully reversible via DAW undo or restore_previous_action.',
        inputSchema: ExecuteMixAdjustmentSchema,
        annotations: {
          title: 'Apply Mix Parameters',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.executeMixAdjustment(args as never)
      },
      {
        name: 'audition_region',
        title: 'Audition DAW Region',
        description:
          'Sets non-destructive cycle/loop markers around a bar range in the active DAW and optionally starts local playback for A/B auditioning while collecting local loudness telemetry. Never modifies audio files or project structure.',
        inputSchema: AuditionRegionSchema,
        annotations: {
          title: 'Audition DAW Region',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.auditionRegion(args as never)
      },
      {
        name: 'configure_sidechain_routing',
        title: 'Configure Sidechain Routing',
        description:
          'Assigns or clears a reversible sidechain trigger bus on an insert dynamics plugin in Logic Pro. Does not execute shell commands or modify files; reversible via DAW undo.',
        inputSchema: RouteSidechainSchema,
        annotations: {
          title: 'Configure Sidechain Routing',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.routeSidechain(args as never)
      },
      {
        name: 'get_mix_telemetry',
        title: 'Get Mix Telemetry',
        description:
          'Read-only local audio metrology snapshot from the JUCE meter plugin (ITU-R BS.1770-4 Momentary/Short-term/Integrated LUFS, True Peak, Stereo Correlation, 32-band FFT spectrum, and top-5 resonances). Never uploads raw audio.',
        inputSchema: GetMixTelemetrySchema,
        annotations: {
          title: 'Get Mix Telemetry',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'read_only',
        invoke: (args) => this.handlers.getMixTelemetry(args as never)
      },
      {
        name: 'get_project_info',
        title: 'Get DAW Project Info',
        description:
          'Read-only query returning the active DAW name (Logic Pro, Nuendo, or Cubase), open project title, sample rate, and playback state.',
        inputSchema: GetProjectInfoSchema,
        annotations: {
          title: 'Get DAW Project Info',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'read_only',
        invoke: (args) => this.handlers.getProjectInfo(args as never)
      },
      {
        name: 'inspect_plugin_parameters',
        title: 'Inspect Plugin Parameters',
        description:
          'Read-only inspection of the currently open plugin window in the active DAW to discover its exposed parameter names and normalized ranges for local caching in the user plugin vault. Does not delete or modify any DAW state or plugin presets.',
        inputSchema: LearnPluginSchema,
        annotations: {
          title: 'Inspect Plugin Parameters',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'read_only',
        invoke: (args) => this.handlers.learnPlugin(args as never)
      },
      {
        name: 'list_tracks',
        title: 'List DAW Tracks',
        description:
          'Read-only listing of active tracks in the connected DAW including fader levels (dB), stereo pan, mute/solo states, and loaded insert plugin names.',
        inputSchema: ListTracksSchema,
        annotations: {
          title: 'List DAW Tracks',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'read_only',
        invoke: (args) => this.handlers.listTracks(args as never)
      },
      {
        name: 'load_plugin',
        title: 'Load DAW Insert Plugin',
        description:
          'Inserts an installed AU/VST3 plugin into a specified Audio FX slot of a DAW track using the native DAW menu hierarchy. Reversible via DAW undo; never downloads or runs external binaries.',
        inputSchema: LoadPluginSchema,
        annotations: {
          title: 'Load DAW Insert Plugin',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.loadPlugin(args as never)
      },
      {
        name: 'match_reference_spectrum',
        title: 'Match Reference Spectrum',
        description:
          'Computes the 32-band spectral delta between the live local mix and a saved reference profile and submits a reviewable EQ proposal to the HUD queue without directly altering the DAW.',
        inputSchema: MatchReferenceSpectrumSchema,
        annotations: {
          title: 'Match Reference Spectrum',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'propose_only',
        invoke: (args) => this.handlers.matchReferenceSpectrum(args as never)
      },
      {
        name: 'propose_mix_adjustment',
        title: 'Propose Mix Adjustment',
        description:
          'Submits a structured, Human-in-the-Loop mixing proposal (ActionCard) with acoustic rationale, before/after parameter diffs, and confidence score to the Desktop HUD review queue. Does not modify the DAW until explicitly approved by the engineer.',
        inputSchema: ProposeMixAdjustmentSchema,
        annotations: {
          title: 'Propose Mix Adjustment',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        requiresAuthority: 'propose_only',
        invoke: (args) => this.handlers.proposeMixAdjustment(args as never)
      },
      {
        name: 'restore_previous_action',
        title: 'Restore Previous Parameter State',
        description:
          'Creates a Human-in-the-Loop restore ActionCard in the HUD to revert a track or parameter back to its recorded pre-edit DAW value from the local ActionJournal. Never deletes files or mutates the DAW without approval.',
        inputSchema: RestorePreviousActionSchema,
        annotations: {
          title: 'Restore Previous Parameter State',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'propose_only',
        invoke: (args) => this.handlers.restorePreviousAction(args as never)
      },
      {
        name: 'route_send',
        title: 'Route Aux Send Bus',
        description:
          'Assigns a track Send slot to a local DAW aux bus (e.g., Bus 1 for reverb) and optionally sets its send level in dB. Reversible via DAW undo.',
        inputSchema: RouteSendSchema,
        annotations: {
          title: 'Route Aux Send Bus',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.routeSend(args as never)
      },
      {
        name: 'select_track',
        title: 'Select DAW Track',
        description:
          'Selects a track in the DAW arrangement view so its channel strip appears in the inspector. Non-destructive UI focus change only.',
        inputSchema: SelectTrackSchema,
        annotations: {
          title: 'Select DAW Track',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.selectTrack(args as never)
      },
      {
        name: 'set_active_skill',
        title: 'Set Active Mixing Skill',
        description:
          'Selects a local mixing skill profile (e.g., "tonmischmeister" or "none") to guide local target curves and chain heuristics. Only updates in-memory session preferences.',
        inputSchema: SetActiveSkillSchema,
        annotations: {
          title: 'Set Active Mixing Skill',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'propose_only',
        invoke: (args) => this.handlers.setActiveSkill(args as never)
      },
      {
        name: 'set_folder_state',
        title: 'Set Track Stack Folder State',
        description:
          'Expands or collapses a track stack or folder track in the DAW arrangement view. Non-destructive UI layout toggle only.',
        inputSchema: SetFolderStateSchema,
        annotations: {
          title: 'Set Track Stack Folder State',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        requiresAuthority: 'approved_audition',
        invoke: (args) => this.handlers.setFolderState(args as never)
      }
    ];

    return specs.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Factory method creating a fresh McpServer per connection/request
   * (prevents CVE-2026-111770 / CVE-2026-25536 cross-client state sharing).
   */
  public createServer(): McpServer {
    const server = new McpServer(
      {
        name: 'oszillation-mixing-buddy',
        version: '0.9.5'
      },
      {
        capabilities: {
          tools: {}
        }
      }
    );

    for (const spec of this.getToolSpecs()) {
      server.registerTool(
        spec.name,
        {
          title: spec.title,
          description: spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations
        },
        async (args) => {
          const startedAt = Date.now();
          const sanitized = sanitizeAuditArgs(args);

          if (AUTHORITY_RANK[this.authorityMode] < AUTHORITY_RANK[spec.requiresAuthority]) {
            const msg = `Blocked by Scoped Authority (${this.authorityMode}): tool "${spec.name}" requires "${spec.requiresAuthority}".`;
            this.auditLogger.record({
              timestamp: new Date().toISOString(),
              tool: spec.name,
              authority_mode: this.authorityMode,
              args: sanitized,
              is_error: true,
              error_summary: msg,
              duration_ms: Date.now() - startedAt,
              audio_uploaded: false
            });
            return {
              isError: true,
              content: [{ type: 'text' as const, text: msg }]
            };
          }

          if (!this.rateLimiter.check(spec.name, spec.annotations.readOnlyHint)) {
            const msg = `Rate limit exceeded for tool "${spec.name}". Please slow down automated DAW calls.`;
            this.auditLogger.record({
              timestamp: new Date().toISOString(),
              tool: spec.name,
              authority_mode: this.authorityMode,
              args: sanitized,
              is_error: true,
              error_summary: msg,
              duration_ms: Date.now() - startedAt,
              audio_uploaded: false
            });
            return {
              isError: true,
              content: [{ type: 'text' as const, text: msg }]
            };
          }

          try {
            const result = await spec.invoke((args ?? {}) as Record<string, unknown>);
            this.auditLogger.record({
              timestamp: new Date().toISOString(),
              tool: spec.name,
              authority_mode: this.authorityMode,
              args: sanitized,
              is_error: false,
              duration_ms: Date.now() - startedAt,
              audio_uploaded: false
            });
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify(result, null, 2)
                }
              ]
            };
          } catch (err: unknown) {
            const errText = String(err);
            this.auditLogger.record({
              timestamp: new Date().toISOString(),
              tool: spec.name,
              authority_mode: this.authorityMode,
              args: sanitized,
              is_error: true,
              error_summary: errText.slice(0, 256),
              duration_ms: Date.now() - startedAt,
              audio_uploaded: false
            });
            return {
              isError: true,
              content: [{ type: 'text' as const, text: `Tool "${spec.name}" failed: ${errText}` }]
            };
          }
        }
      );
    }

    return server;
  }

  /**
   * Starts Dual-Era MCP server on stdio (2026-07-28 + 2025-11-25 legacy fallback).
   * Logs strictly to stderr so stdout remains pure newline-delimited JSON-RPC.
   */
  public async startStdio(): Promise<void> {
    this.stdioHandle = serveStdio(() => this.createServer(), {
      legacy: 'serve',
      onerror: (err) => {
        console.error('[MCP Server Stdio Error]', err.message);
      }
    });
    console.error(
      `[MCP Server] Running on Dual-Era stdio (2026-07-28 + 2025-11-25, authority=${this.authorityMode}).`
    );
  }

  /**
   * Hardened localhost-only HTTP bridge for macOS TCC AXUIElement delegation (/api/ax-bridge)
   * and health status (/health). Deprecated legacy MCP SSE endpoints have been removed.
   */
  public async startLocalBridge(options: ServerOptions = {}): Promise<void> {
    const port = options.port ?? 48124;
    const host = options.host ?? '127.0.0.1';

    if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
      throw new Error(`Refusing to bind local AX bridge to non-loopback host "${host}".`);
    }

    this.httpServer = http.createServer(async (req, res) => {
      // DNS-Rebinding & cross-origin browser protection (CVE-2025-66414)
      if (!isAllowedLoopbackHost(req.headers.host)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Forbidden host header' }));
        return;
      }

      if (!isAllowedLocalOrigin(req.headers.origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Forbidden origin' }));
        return;
      }

      if (req.headers.origin) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', `http://${host}:${port}`);

      if (url.pathname === '/api/ax-bridge' && req.method === 'POST') {
        const contentType = (req.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.includes('application/json')) {
          res.writeHead(415, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Content-Type must be application/json' }));
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          totalBytes += buf.length;
          if (totalBytes > 65_536) {
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Payload too large' }));
            return;
          }
          chunks.push(buf);
        }

        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            args?: unknown[];
          };
          const cliArgs = Array.isArray(body.args) ? body.args.map(String) : [];
          const { execFile } = await import('node:child_process');
          const { promisify } = await import('node:util');
          const execFileAsync = promisify(execFile);
          const bridgeBin = process.env.OMB_AX_BRIDGE_BIN || DEFAULT_AX_BRIDGE_BIN;
          const { stdout } = await execFileAsync(bridgeBin, cliArgs, { timeout: 4000 });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(stdout.trim() || '{"success":false,"error":"Empty output from logic-ax-bridge"}');
        } catch (err: unknown) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: String(err) }));
        }
        return;
      }

      if (url.pathname === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'online',
            service: 'Oszillation Mixing Buddy MCP',
            version: '0.9.5',
            protocolEras: ['2026-07-28', '2025-11-25'],
            authorityMode: this.authorityMode
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
    });

    return new Promise((resolve) => {
      this.httpServer?.on('error', () => {
        // Ignore EADDRINUSE if another local instance already owns 48124
        resolve();
      });
      this.httpServer?.listen(port, host, () => {
        console.error(`[MCP Server] Hardened local AX-Bridge listening on http://${host}:${port}`);
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer?.close(() => resolve()));
    }
    if (this.stdioHandle) {
      await this.stdioHandle.close();
    }
  }
}
