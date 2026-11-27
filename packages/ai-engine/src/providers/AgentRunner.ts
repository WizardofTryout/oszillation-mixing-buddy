/**
 * AgentRunner.ts – Gemini ReAct Tool-Calling Loop (v2)
 *
 * Changes vs v1:
 *  - Role-Fix: function responses are injected as { role: 'user', parts: [{ functionResponse }] }
 *    to avoid the "Role 'function' is not supported" 400 error from the Gemini API.
 *  - Multi-Key Pool: accepts apiKeys: string[] and rotates on 429 / 503.
 *  - 300 ms inter-tool delay to avoid burst quota hits on the free tier.
 *
 * Tools exposed to Gemini:
 *   1. list_tracks          – fetch live channel strips + inserts from DAW
 *   2. get_track_details    – get insert slots for a specific track
 *   3. audition_region      – locate to bar, play N seconds, stop
 *   4. propose_mix_adjustment – final, validated MixActionProposal
 */

import { GoogleGenerativeAI, type FunctionDeclaration, SchemaType } from '@google/generative-ai';
import {
  type MixActionProposal,
  type TrackDescriptor,
  type MetrologyTelemetryFrame,
  type TargetScope,
  type TargetProfile,
  type GenreProfileId,
  type ReferenceTrackProfile,
  resolveTargetProfile,
  calculateTargetCurve32Bands,
  ISO_CENTER_FREQS
} from '@mixing-buddy/shared-types';
import { MIXING_BUDDY_SYSTEM_PROMPT, type MixAnalysisContext } from '../prompts.js';
import { normalizeProposal } from './GeminiProvider.js';
import { dialogueMemory } from '../memory/DialogueMemory.js';
import { buildSessionMemoryBlock } from '../memory/SessionMemoryBlock.js';

// --------------------------------------------------------------------------
// Types
// --------------------------------------------------------------------------

export type AgentStepStatus = 'running' | 'done' | 'error';

export interface AgentStep {
  id: string;
  icon: string;
  label: string;
  status: AgentStepStatus;
  detail?: string;
}

export interface AgentUsageStats {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
  durationMs: number;
  turnsCount: number;
  model: string;
  activeKeyCount: number;
  estimatedCostUsd: number;
}

export interface AgentRunnerConfig {
  /**
   * Single key (backwards compat) – converted internally to a single-element pool.
   * Prefer apiKeys for multi-key rotation.
   */
  apiKey?: string;
  /** Multi-key pool: rotated on 429 / 503 */
  apiKeys?: string[];
  modelName?: string;
  /** Invokes a Tauri command – provided by caller so this file stays framework-agnostic */
  invokeTauri: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  /** Called whenever a new step starts or its status changes */
  onStep: (step: AgentStep) => void;
  /** Optional accessor for live telemetry frame from audio meter plugin */
  getTelemetry?: () => MetrologyTelemetryFrame | null;
  /** Optional callback for token usage, latency and key pool telemetry */
  onUsageUpdate?: (stats: AgentUsageStats) => void;
}

export interface AgentRunResult {
  assistantText: string;
  proposal?: MixActionProposal;
  steps: AgentStep[];
  usage?: AgentUsageStats;
}

// --------------------------------------------------------------------------
// Tool Declarations
// --------------------------------------------------------------------------

const TOOL_LIST_TRACKS: FunctionDeclaration = {
  name: 'list_tracks',
  description:
    'Fetch live channel strips and insert plugins from the active DAW session. ' +
    'Always call this BEFORE proposing EQ or dynamics changes to discover which plugins exist on each track.',
  parameters: {
    type: SchemaType.OBJECT,
    properties: {}
  }
};

const TOOL_AUDITION_REGION: FunctionDeclaration = {
  name: 'audition_region',
  description:
    'Locate the DAW playhead to a specific bar and play back for a range of bars or duration in seconds so the engineer can hear the mix at that position.',
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      startBar: { type: SchemaType.INTEGER, description: 'Start bar number to locate to (1-based)' },
      endBar: { type: SchemaType.INTEGER, description: 'Optional end bar number (e.g. 13 for "Takt 9 bis 13")' },
      durationSeconds: { type: SchemaType.NUMBER, description: 'Playback duration in seconds (computed automatically from bar range if not specified)' }
    },
    required: ['startBar']
  }
};

const TOOL_SET_TRACK_STATE: FunctionDeclaration = {
  name: 'set_track_state',
  description:
    'Directly adjust a track state in the DAW session: set fader volume (dB), pan (-63..+63), mute/solo toggle, or automation mode ("touch", "latch", "read", "write").',
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      trackName: { type: SchemaType.STRING, description: 'Exact or fuzzy name of the track' },
      faderDb: { type: SchemaType.NUMBER, description: 'Target volume in dB (-96.0 to +6.0)' },
      pan: { type: SchemaType.INTEGER, description: 'Pan balance from -63 (hard left) to +63 (hard right)' },
      mute: { type: SchemaType.BOOLEAN, description: 'Mute state' },
      solo: { type: SchemaType.BOOLEAN, description: 'Solo state' },
      automationMode: {
        type: SchemaType.STRING,
        description: 'Automation mode: "read", "touch", "latch", "write", "trim", "off"'
      }
    },
    required: ['trackName']
  }
};

const TOOL_GET_TRACK_DETAILS: FunctionDeclaration = {
  name: 'get_track_details',
  description: 'Get detailed plugin/insert information for a specific track by name.',
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      trackName: { type: SchemaType.STRING, description: 'Exact or fuzzy track name' }
    },
    required: ['trackName']
  }
};

const TOOL_PROPOSE: FunctionDeclaration = {
  name: 'propose_mix_adjustment',
  description:
    'Submit the final, validated mix adjustment proposal. ' +
    'Only call this AFTER you have verified plugin slots with list_tracks.',
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      category: {
        type: SchemaType.STRING,
        format: 'enum',
        enum: ['gain_staging', 'eq_tonal_balance', 'dynamic_control', 'stereo_width', 'masking_reduction']
      },
      title: { type: SchemaType.STRING },
      rationale: { type: SchemaType.STRING },
      confidenceScore: { type: SchemaType.NUMBER },
      deltas: {
        type: SchemaType.ARRAY,
        items: {
          type: SchemaType.OBJECT,
          properties: {
            trackId: { type: SchemaType.STRING },
            trackName: { type: SchemaType.STRING },
            slotIndex: { type: SchemaType.INTEGER },
            pluginName: { type: SchemaType.STRING },
            parameterName: { type: SchemaType.STRING },
            currentValue: { type: SchemaType.NUMBER },
            proposedValue: { type: SchemaType.NUMBER },
            unit: { type: SchemaType.STRING }
          },
          required: ['trackId', 'trackName', 'parameterName', 'currentValue', 'proposedValue', 'unit']
        }
      },
      sidechainRoute: {
        type: SchemaType.OBJECT,
        description: 'Optional sidechain routing (e.g. Kick trigger for Bass compressor ducking)',
        properties: {
          trackName: { type: SchemaType.STRING, description: 'Target track name to receive the sidechain signal (e.g. "Simple Foundation")' },
          slotIndex: { type: SchemaType.INTEGER, description: 'Insert slot index of the receiver plugin (e.g. 2 for Compressor)' },
          sourcePath: { type: SchemaType.STRING, description: 'Source path of the trigger track or bus (e.g. "Audio > Motown Revisited Kit" or "Bus > Bus 1")' }
        },
        required: ['trackName', 'sourcePath']
      }
    },
    required: ['category', 'title', 'rationale', 'confidenceScore', 'deltas']
  }
};

// --------------------------------------------------------------------------
// Audition Intent Parsing (Single-Pass Deterministisch)
// --------------------------------------------------------------------------

export function parseAuditionIntent(
  prompt: string,
  isSilentSignal?: boolean
): { startBar: number; endBar: number; durationSeconds: number } | null {
  const lower = prompt.toLowerCase();

  // 1. Bereichssuche: "Takt 9 bis 13", "Takt 9 - 13", "Bar 9 to 13"
  const rangeMatch = prompt.match(/(?:takt|bar|bars|takte)\s*(\d+)\s*(?:bis|to|-|\.\.)\s*(?:takt|bar)?\s*(\d+)/i);
  if (rangeMatch) {
    const s = parseInt(rangeMatch[1], 10);
    const e = parseInt(rangeMatch[2], 10);
    const startBar = Math.max(1, Math.min(s, e));
    const endBar = Math.max(startBar + 1, Math.max(s, e));
    const barCount = endBar - startBar;
    // 2.4s pro Takt bei 100 BPM (z. B. 4 Takte = 9.6s)
    const durationSeconds = Math.round(Math.max(2.0, Math.min(30.0, barCount * 2.4)) * 10) / 10;
    return { startBar, endBar, durationSeconds };
  }

  // 2. Einzelner Takt: "starte bei Takt 25", "ab Takt 9", "Takt 9", "bar 16"
  const singleMatch = prompt.match(/(?:takt|bar)\s*(\d+)/i);
  if (singleMatch) {
    const startBar = Math.max(1, parseInt(singleMatch[1], 10));
    const endBar = startBar + 4;
    const durationSeconds = 9.6;
    return { startBar, endBar, durationSeconds };
  }

  // 3. Hör-, Analyse-, Optimierungs-, Aussteuerungs- oder Abspielanweisung:
  const wantsAuditionOrAnalysis =
    lower.includes('höre') ||
    lower.includes('hoer') ||
    lower.includes('listen') ||
    lower.includes('audition') ||
    lower.includes('analys') ||
    lower.includes('optimier') ||
    lower.includes('anpass') ||
    lower.includes('aussteuer') ||
    lower.includes('sollkurve') ||
    lower.includes('soll-kurve') ||
    lower.includes('kurve') ||
    lower.includes('target') ||
    lower.includes('profil') ||
    lower.includes('korrigier') ||
    lower.includes('korrektur') ||
    lower.includes('abmisch') ||
    lower.includes('mix') ||
    lower.includes('kanäle') ||
    lower.includes('kanaele') ||
    lower.includes('sound') ||
    lower.includes('klang') ||
    lower.includes('einstellung') ||
    lower.includes('loop') ||
    lower.includes('play') ||
    lower.includes('wiedergabe') ||
    lower.includes('bass') ||
    lower.includes('kick') ||
    lower.includes('snare') ||
    lower.includes('vocal') ||
    lower.includes('laut') ||
    lower.includes('leise') ||
    lower.includes('pegel') ||
    lower.includes('level') ||
    lower.includes('fader') ||
    lower.includes('eq') ||
    lower.includes('equaliz') ||
    lower.includes('frequenz') ||
    lower.includes('kompressor') ||
    lower.includes('compressor') ||
    lower.includes('vorschlag') ||
    lower.includes('empfehl') ||
    lower.includes('tipp') ||
    lower.includes('check') ||
    lower.includes('prüf') ||
    lower.includes('pruef') ||
    Boolean(isSilentSignal);

  if (wantsAuditionOrAnalysis) {
    // 0 = Wiedergabe direkt ab aktueller Playhead-Cursor-Position in Logic Pro!
    return { startBar: 0, endBar: 0, durationSeconds: 6.0 };
  }

  return null;
}

// --------------------------------------------------------------------------
// 32-Band Ist- vs. Soll-Kurven Spektralanalyse
// --------------------------------------------------------------------------

export interface SpectralDeviationAnalysis {
  zoneReport: string[];
  criticalOutliers: Array<{ freqHz: number; measuredDb: number; targetDb: number; deltaDb: number }>;
  maxExcessPeak?: { freqHz: number; deltaDb: number };
  maxDeficitPeak?: { freqHz: number; deltaDb: number };
  reportText: string;
}

export function computeSpectralTargetAnalysis(
  measuredBands: number[] | undefined,
  targetCurve32: number[],
  resonances?: Array<{ frequencyHz: number; magnitudeDb: number; qEstimate: number }>,
  targetLabel: string = 'SOLL-KURVE'
): SpectralDeviationAnalysis {
  if (!measuredBands || measuredBands.length < 32) {
    return {
      zoneReport: ['Keine FFT-Spektraldaten im aktuellen Frame vorhanden'],
      criticalOutliers: [],
      reportText: `FFT-Spektralanalyse vs. ${targetLabel}: Keine Messdaten (Stille oder DAW-Meter inaktiv)`
    };
  }

  const zoneDefs = [
    { name: 'Sub-Bass', range: '20-50 Hz', indices: [0, 1, 2, 3, 4] },
    { name: 'Bass', range: '63-200 Hz', indices: [5, 6, 7, 8, 9, 10] },
    { name: 'Low-Mid', range: '250-500 Hz', indices: [11, 12, 13, 14] },
    { name: 'High-Mid', range: '630-4000 Hz', indices: [15, 16, 17, 18, 19, 20, 21, 22, 23] },
    { name: 'Air / Brilliance', range: '5-20 kHz', indices: [24, 25, 26, 27, 28, 29, 30, 31] }
  ];

  const allActiveDeltas: Array<{ freqHz: number; measuredDb: number; targetDb: number; deltaDb: number }> = [];
  const zoneReport: string[] = [];

  for (const zone of zoneDefs) {
    const activeInZone = zone.indices
      .map((idx) => {
        const m = measuredBands[idx];
        const t = targetCurve32[idx];
        if (typeof m !== 'number' || typeof t !== 'number') return null;
        if (m < -75) return null; // Noise floor / inaktiv
        const delta = Math.round((m - t) * 10) / 10;
        const item = {
          freqHz: ISO_CENTER_FREQS[idx] ?? 0,
          measuredDb: Math.round(m * 10) / 10,
          targetDb: Math.round(t * 10) / 10,
          deltaDb: delta
        };
        allActiveDeltas.push(item);
        return item;
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    if (activeInZone.length === 0) {
      zoneReport.push(`  • ${zone.name} (${zone.range}): Kein Signal / unter -75 dBFS`);
      continue;
    }

    const avgDelta = Math.round((activeInZone.reduce((acc, cur) => acc + cur.deltaDb, 0) / activeInZone.length) * 10) / 10;
    const maxItem = [...activeInZone].sort((a, b) => Math.abs(b.deltaDb) - Math.abs(a.deltaDb))[0];

    let icon = '✅';
    let status = 'Ausgewogen';
    if (avgDelta > 6.0 || (maxItem && maxItem.deltaDb > 7.0)) {
      icon = '⚠️ EXZESS';
      status = `+${avgDelta > 0 ? avgDelta : maxItem.deltaDb} dB ÜBER ${targetLabel} (Starkes Dröhnen / Überhang bei ${maxItem.freqHz} Hz!)`;
    } else if (avgDelta > 2.5 || (maxItem && maxItem.deltaDb > 3.0)) {
      icon = '📈 Erhöht';
      status = `+${avgDelta > 0 ? avgDelta : maxItem.deltaDb} dB über ${targetLabel} (Peak bei ${maxItem.freqHz} Hz)`;
    } else if (avgDelta < -6.0 || (maxItem && maxItem.deltaDb < -7.0)) {
      icon = '📉 Defizit';
      status = `${avgDelta} dB unter ${targetLabel} (fehlt im Mix)`;
    } else if (avgDelta < -2.5) {
      icon = '📉 Leicht unter Soll';
      status = `${avgDelta} dB unter ${targetLabel}`;
    }

    zoneReport.push(`  • ${zone.name} (${zone.range}): ${icon} ${status} (Mittel: ${avgDelta >= 0 ? '+' : ''}${avgDelta} dB)`);
  }

  // Top Ausreißer (> 2.5 dB Abweichung)
  const criticalOutliers = allActiveDeltas
    .filter((d) => Math.abs(d.deltaDb) >= 2.5)
    .sort((a, b) => Math.abs(b.deltaDb) - Math.abs(a.deltaDb))
    .slice(0, 4);

  const excessItems = allActiveDeltas.filter((d) => d.deltaDb > 2.0).sort((a, b) => b.deltaDb - a.deltaDb);
  const maxExcessPeak = excessItems.length > 0 ? { freqHz: excessItems[0].freqHz, deltaDb: excessItems[0].deltaDb } : undefined;

  const deficitItems = allActiveDeltas.filter((d) => d.deltaDb < -2.0).sort((a, b) => a.deltaDb - b.deltaDb);
  const maxDeficitPeak = deficitItems.length > 0 ? { freqHz: deficitItems[0].freqHz, deltaDb: deficitItems[0].deltaDb } : undefined;

  let reportText = `RTA SPECTRUM TARGET DEVIATION (IST-SIGNAL VS. ${targetLabel}):\n` +
    zoneReport.join('\n');

  if (criticalOutliers.length > 0) {
    reportText += `\n  Kritische Frequenz-Spitzen (größte Abweichungen zu ${targetLabel}):\n` +
      criticalOutliers.map((o) => `    * ${o.freqHz} Hz: ${o.deltaDb >= 0 ? '+' : ''}${o.deltaDb} dB (Ist: ${o.measuredDb} dBFS, Soll: ${o.targetDb} dBFS)`).join('\n');
  }

  if (resonances && resonances.length > 0) {
    const strongRes = resonances.filter((r) => r.magnitudeDb > -35).slice(0, 3);
    if (strongRes.length > 0) {
      reportText += `\n  Erkannte Resonanzen: ` +
        strongRes.map((r) => `${Math.round(r.frequencyHz)} Hz (${Math.round(r.magnitudeDb * 10) / 10} dB, Q=${Math.round(r.qEstimate * 10) / 10})`).join(', ');
    }
  }

  return {
    zoneReport,
    criticalOutliers,
    maxExcessPeak,
    maxDeficitPeak,
    reportText
  };
}

// --------------------------------------------------------------------------
// AgentRunner
// --------------------------------------------------------------------------

export class AgentRunner {
  public static cumulativeSessionTokens = 0;
  public static cumulativePromptTokens = 0;
  public static cumulativeCandidatesTokens = 0;
  public static cumulativeTurnsCount = 0;

  public static resetSessionTokens(): void {
    AgentRunner.cumulativeSessionTokens = 0;
    AgentRunner.cumulativePromptTokens = 0;
    AgentRunner.cumulativeCandidatesTokens = 0;
    AgentRunner.cumulativeTurnsCount = 0;
  }

  // ── Legal Studio Multi-Key Engine ─────────────────────────────────────────
  public static keyRequestHistory: Map<string, number[]> = new Map();
  public static lastGlobalApiCallTime = 0;
  public static globalKeyIndex = 0;

  private cfg: AgentRunnerConfig;
  private steps: AgentStep[] = [];
  private fetchedStrips: ChannelStrip[] | null = null;

  /** Resolved key pool (always non-empty after construction guard) */
  public apiKeys: string[] = [];
  /** Current key index in apiKeys pool */
  public currentKeyIndex = 0;
  /** Active model (supports 503 resilient fallback) */
  public activeModel: string = 'gemini-3.8-flash';

  constructor(config: AgentRunnerConfig) {
    this.cfg = config;
    this.activeModel = config.modelName || 'gemini-3.8-flash';
    // Build key pool from apiKeys or fall back to apiKey
    if (config.apiKeys && config.apiKeys.length > 0) {
      this.apiKeys = config.apiKeys.map((k) => k.trim()).filter((k) => k.length > 5);
    } else if (config.apiKey && config.apiKey.trim().length > 5) {
      this.apiKeys = [config.apiKey.trim()];
    }
    if (this.apiKeys.length > 0) {
      this.currentKeyIndex = AgentRunner.globalKeyIndex % this.apiKeys.length;
    }
  }

  // Backward compatibility getter
  public get keyPool(): string[] {
    return this.apiKeys;
  }

  // ── Proactive Key Rotation with 80% Quota Capping & Pacing ────────────────

  /**
   * Proaktive Rotation bei JEDEM Request + 80% Quota-Deckelung (max 4 Anfragen/60s)
   * + Mindestabstand (Pacing) von mindestens 1.500 ms.
   */
  private async getNextKeyWithPacing(signal?: AbortSignal): Promise<string> {
    if (this.apiKeys.length === 0) {
      throw new Error('Kein gültiger API-Key im Pool konfiguriert.');
    }

    // 1. Mindestabstand (Pacing): mind. 1.500 ms zwischen zwei API-Aufrufen
    const now = Date.now();
    const elapsed = now - AgentRunner.lastGlobalApiCallTime;
    if (elapsed < 1500) {
      const waitMs = 1500 - elapsed;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    this.checkAborted(signal);

    // 2. Proaktive Rotation bei JEDEM Request
    const poolSize = this.apiKeys.length;
    let chosenKey: string | null = null;

    for (let attempt = 0; attempt < poolSize; attempt++) {
      this.currentKeyIndex = (this.currentKeyIndex + 1) % poolSize;
      AgentRunner.globalKeyIndex = this.currentKeyIndex;
      const candidateKey = this.apiKeys[this.currentKeyIndex];

      // 60-Sekunden-Historie bereinigen
      const currentTime = Date.now();
      const history = (AgentRunner.keyRequestHistory.get(candidateKey) || []).filter(
        (ts) => currentTime - ts < 60000
      );
      AgentRunner.keyRequestHistory.set(candidateKey, history);

      // 80% Quota-Deckelung (Free-Tier Limit: 5 RPM -> max. 4 Anfragen in den letzten 60s)
      if (history.length < 4) {
        chosenKey = candidateKey;
        break;
      }
      // Wenn bereits 4 Anfragen: diesen Key proaktiv überspringen und nächsten im Pool wählen
    }

    // Falls alle Keys an ihrer 80% Grenze sind: warte kurz auf den ältesten Zeitstempel
    if (!chosenKey) {
      this.currentKeyIndex = (this.currentKeyIndex + 1) % poolSize;
      AgentRunner.globalKeyIndex = this.currentKeyIndex;
      chosenKey = this.apiKeys[this.currentKeyIndex];
      const history = AgentRunner.keyRequestHistory.get(chosenKey) || [];
      if (history.length > 0) {
        const oldest = history[0];
        const waitMs = Math.max(500, Math.min(15000, 60000 - (Date.now() - oldest) + 100));
        const waitStep = this.addStep(
          '⏳',
          `80% Quota aller Keys erreicht · Pacing (${(waitMs / 1000).toFixed(1)}s)...`
        );
        await agentDelay(waitMs, signal);
        this.resolveStep(waitStep, 'Quota wieder frei');
      }
    }

    // Zeitstempel für diesen Key registrieren
    const finalHistory = (AgentRunner.keyRequestHistory.get(chosenKey) || []).filter(
      (ts) => Date.now() - ts < 60000
    );
    finalHistory.push(Date.now());
    AgentRunner.keyRequestHistory.set(chosenKey, finalHistory);
    AgentRunner.lastGlobalApiCallTime = Date.now();

    return chosenKey;
  }

  // ── Step helpers ──────────────────────────────────────────────────────────

  private addStep(icon: string, label: string): AgentStep {
    const step: AgentStep = {
      id: `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      icon,
      label,
      status: 'running'
    };
    this.steps.push(step);
    this.cfg.onStep({ ...step });
    return step;
  }

  private resolveStep(step: AgentStep, detail?: string): void {
    step.status = 'done';
    if (detail) step.detail = detail;
    this.cfg.onStep({ ...step });
  }

  private errorStep(step: AgentStep, detail: string): void {
    step.status = 'error';
    step.detail = detail;
    this.cfg.onStep({ ...step });
  }

  // ── Zero-Turn Local Prefetching ──────────────────────────────────────────

  private async prefetchChannelStrips(fallbackTracks: TrackDescriptor[]): Promise<ChannelStrip[]> {
    try {
      let rawList: any[] = [];
      try {
        const rawResult = await this.cfg.invokeTauri<any>('list_channel_strips');
        rawList =
          rawResult?.channelStrips ??
          rawResult?.channel_strips ??
          (Array.isArray(rawResult) ? rawResult : []);
      } catch {}

      if (!rawList || rawList.length === 0) {
        try {
          const fallback = await this.cfg.invokeTauri<any>('get_channel_strips');
          rawList =
            fallback?.channelStrips ??
            fallback?.channel_strips ??
            (Array.isArray(fallback) ? fallback : []);
        } catch {}
      }

      if (!rawList || rawList.length === 0) {
        try {
          const fallbackTracksRes = await this.cfg.invokeTauri<any>('get_tracks');
          rawList =
            fallbackTracksRes?.tracks ??
            fallbackTracksRes?.channelStrips ??
            fallbackTracksRes?.channel_strips ??
            (Array.isArray(fallbackTracksRes) ? fallbackTracksRes : []);
        } catch {}
      }

      if (!rawList || rawList.length === 0) {
        try {
          const res = await fetch('http://127.0.0.1:48123/api/tracks');
          if (res.ok) {
            const json = await res.json();
            rawList = Array.isArray(json.tracks) ? json.tracks : Array.isArray(json) ? json : [];
          }
        } catch {}
      }

      if (rawList && rawList.length > 0) {
        return rawList.map((item: any) => ({
          trackName: item.trackName || item.track_name || item.name || 'Track',
          faderDb: typeof item.faderDb === 'number' ? item.faderDb : typeof item.volume === 'number' ? item.volume : 0.0,
          pan: typeof item.pan === 'number' ? item.pan : 0,
          inserts: (item.inserts || item.insertSlots || []).map((ins: any, idx: number) => ({
            slot: typeof ins.slot === 'number' ? ins.slot : typeof ins.slotIndex === 'number' ? ins.slotIndex : idx,
            name: ins.name || ins.pluginName || ins.plugin_name || 'Plugin'
          }))
        }));
      }
    } catch (err) {
      console.warn('Prefetch error:', err);
    }

    // Fallback: convert passed-in TrackDescriptor[]
    return (fallbackTracks || []).map((t) => ({
      trackName: t.name,
      faderDb: 0.0,
      pan: 0,
      inserts: t.insertSlots.filter(Boolean).map((s, idx) => ({
        slot: s!.slotIndex ?? idx,
        name: s!.pluginName
      }))
    }));
  }

  // ── Tool Implementations ──────────────────────────────────────────────────

  private async executeListTracks(): Promise<string> {
    const step = this.addStep('📋', 'Live-Spuren & Channel Strips laden');
    try {
      if (this.fetchedStrips && this.fetchedStrips.length > 0) {
        const summary = this.fetchedStrips.map((s) => ({
          name: s.trackName,
          inserts: (s.inserts ?? []).map((ins) => `Slot ${ins.slot}: ${ins.name}`)
        }));
        this.resolveStep(step, `${this.fetchedStrips.length} Spuren (aus Cache)`);
        return JSON.stringify(summary);
      }

      const strips = await this.prefetchChannelStrips([]);
      this.fetchedStrips = strips;
      const summary = strips.map((s) => ({
        name: s.trackName,
        inserts: (s.inserts ?? []).map((ins) => `Slot ${ins.slot}: ${ins.name}`)
      }));
      this.resolveStep(step, `${strips.length} Spuren geladen`);
      return JSON.stringify(summary);
    } catch (err) {
      this.errorStep(step, String(err));
      return JSON.stringify({ error: String(err), channelStrips: [] });
    }
  }

  private async executeGetTrackDetails(trackName: string): Promise<string> {
    const step = this.addStep('🔍', `Inserts auf „${trackName}" prüfen`);
    try {
      let strips: ChannelStrip[] = this.fetchedStrips ?? [];
      let match = strips.find(
        (s) =>
          s.trackName.toLowerCase().includes(trackName.toLowerCase()) ||
          trackName.toLowerCase().includes(s.trackName.toLowerCase())
      );
      if (!match) {
        await this.executeListTracks();
        strips = this.fetchedStrips ?? [];
        match = strips.find(
          (s) =>
            s.trackName.toLowerCase().includes(trackName.toLowerCase()) ||
            trackName.toLowerCase().includes(s.trackName.toLowerCase())
        );
        if (!match) {
          this.resolveStep(step, 'Spur nicht gefunden');
          return JSON.stringify({ error: `Track '${trackName}' not found`, inserts: [] });
        }
      }
      this.resolveStep(step, `${(match.inserts ?? []).length} Inserts auf „${match.trackName}"`);
      return JSON.stringify(match);
    } catch (err) {
      this.errorStep(step, String(err));
      return JSON.stringify({ error: String(err) });
    }
  }

  // ── Abort and Delay helpers ───────────────────────────────────────────────

  private checkAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new Error('Vom Benutzer abgebrochen.');
    }
  }

  private async executeAuditionRegion(
    startBar: number,
    endBar?: number,
    durationSeconds?: number,
    signal?: AbortSignal,
    userPrompt?: string
  ): Promise<string> {
    // Falls userPrompt eine Bar-Range nennt ("Takt 9 bis 13") und endBar nicht übergeben wurde:
    let sBar = startBar;
    let eBar = endBar;
    if ((!eBar || eBar <= sBar) && (!durationSeconds || durationSeconds === 8)) {
      const match = (userPrompt ?? '').match(/(?:takt|bar|bars|takte)\s*(\d+)\s*(?:bis|to|-)\s*(\d+)/i);
      if (match) {
        const pStart = parseInt(match[1], 10);
        const pEnd = parseInt(match[2], 10);
        if (pEnd > pStart) {
          sBar = pStart;
          eBar = pEnd;
        }
      }
    }

    let dur = typeof durationSeconds === 'number' && durationSeconds > 0 ? durationSeconds : 8;
    if (typeof eBar === 'number' && eBar > sBar) {
      const barCount = eBar - sBar;
      // Dynamische Abspieldauer: 2.4s pro Takt bei 100 BPM (z. B. 4 Takte = 9.6s)
      dur = Math.max(2, barCount * 2.4);
    }
    dur = Math.max(2, Math.min(30, dur));

    const stepLabel = sBar >= 1
      ? (eBar && eBar > sBar
          ? `Wiedergabe Takt ${sBar} bis ${eBar} · ${dur.toFixed(1)}s`
          : `Wiedergabe Takt ${sBar} · ${dur.toFixed(1)}s`)
      : `Wiedergabe ab aktueller Playhead-Position · ${dur.toFixed(1)}s`;

    const step = this.addStep('👂', stepLabel);
    try {
      this.checkAborted(signal);

      // Nur wenn sBar >= 1, Playhead an diese Bar-Position setzen.
      // Bei sBar == 0 bleibt der Cursor des Nutzers exakt an der aktuellen Position!
      if (sBar >= 1) {
        await this.cfg.invokeTauri('daw_locate_bar', { bar: sBar });
        await agentDelay(300, signal);
        this.checkAborted(signal);
      }

      await this.cfg.invokeTauri('daw_play', {});
      try {
        await agentDelay(dur * 1000, signal);
      } finally {
        await this.cfg.invokeTauri('daw_stop', {});
      }

      const resText = sBar >= 1
        ? (eBar && eBar > sBar ? `Takt ${sBar} bis ${eBar} abgespielt` : `Takt ${sBar} abgespielt`)
        : `Wiedergabe ab Cursor-Position abgeschlossen`;
      this.resolveStep(step, resText);
      return JSON.stringify({ success: true, startBar: sBar, endBar: eBar, durationSeconds: dur });
    } catch (err) {
      if (signal?.aborted) {
        try {
          await this.cfg.invokeTauri('daw_stop', {});
        } catch {}
        this.errorStep(step, 'Abgebrochen');
        throw err;
      }
      this.errorStep(step, String(err));
      return JSON.stringify({ success: false, error: String(err) });
    }
  }

  private async executeSetTrackState(
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const trackName = String(args.trackName ?? '');
    const step = this.addStep('🎛️', `Spur anpassen: ${trackName}`);
    try {
      this.checkAborted(signal);
      const res = await this.cfg.invokeTauri<any>('set_track_state', {
        trackName,
        faderDb: typeof args.faderDb === 'number' ? args.faderDb : undefined,
        pan: typeof args.pan === 'number' ? args.pan : undefined,
        mute: typeof args.mute === 'boolean' ? args.mute : undefined,
        solo: typeof args.solo === 'boolean' ? args.solo : undefined,
        automationMode: typeof args.automationMode === 'string' ? args.automationMode : undefined
      });

      const details: string[] = [];
      if (typeof args.faderDb === 'number') details.push(`${args.faderDb.toFixed(1)} dB`);
      if (typeof args.pan === 'number') details.push(`Pan: ${args.pan}`);
      if (typeof args.mute === 'boolean') details.push(args.mute ? 'Muted' : 'Unmuted');
      if (typeof args.solo === 'boolean') details.push(args.solo ? 'Soloed' : 'Unsoloed');
      if (typeof args.automationMode === 'string') details.push(`Auto: ${args.automationMode}`);

      this.resolveStep(step, details.join(' · ') || 'Spur aktualisiert');
      return JSON.stringify(res ?? { success: true, trackName });
    } catch (err) {
      if (signal?.aborted) {
        this.errorStep(step, 'Abgebrochen');
        throw err;
      }
      this.errorStep(step, String(err));
      return JSON.stringify({ success: false, error: String(err) });
    }
  }

  // ── Dynamic Session Track Resolver ───────────────────────────────────────

  /**
   * Resolves an LLM-generated track name (which may be abbreviated, MCU-truncated,
   * or slightly mistyped) to the canonical full name as it exists in fetchedStrips.
   *
   * Priority order:
   *  1. Exact match (case-insensitive)
   *  2. One contains the other (case-insensitive)
   *  3. Token-based overlap: ≥ 1 significant token in common
   *  4. Trigram similarity ≥ 0.4
   *  5. No match → return original (unchanged)
   */
  private resolveCanonicalTrackName(aiName: string): string {
    const strips = this.fetchedStrips;
    if (!strips || strips.length === 0) return aiName;

    const lower = aiName.toLowerCase().trim();

    // Prio 1: Exact (case-insensitive)
    const exact = strips.find((s) => s.trackName.toLowerCase().trim() === lower);
    if (exact) return exact.trackName;

    // Prio 2: Substring containment
    const contained = strips.find(
      (s) =>
        s.trackName.toLowerCase().includes(lower) ||
        lower.includes(s.trackName.toLowerCase())
    );
    if (contained) return contained.trackName;

    // Prio 3: Token overlap (≥ 1 significant token, len ≥ 3)
    const aiTokens = lower.split(/[\s_\-\/]+/).filter((t) => t.length >= 3);
    if (aiTokens.length > 0) {
      for (const strip of strips) {
        const stripTokens = strip.trackName.toLowerCase().split(/[\s_\-\/]+/);
        if (aiTokens.some((t) => stripTokens.some((st) => st.includes(t) || t.includes(st)))) {
          return strip.trackName;
        }
      }
    }

    // Prio 4: Trigram similarity
    const trigrams = (s: string): Set<string> => {
      const result = new Set<string>();
      const padded = `  ${s}  `;
      for (let i = 0; i < padded.length - 2; i++) result.add(padded.slice(i, i + 3));
      return result;
    };
    const similarity = (a: string, b: string): number => {
      const ta = trigrams(a);
      const tb = trigrams(b);
      let overlap = 0;
      ta.forEach((t) => { if (tb.has(t)) overlap++; });
      return (2 * overlap) / (ta.size + tb.size);
    };

    let bestScore = 0.4; // minimum threshold
    let bestMatch: string | null = null;
    for (const strip of strips) {
      const score = similarity(lower, strip.trackName.toLowerCase());
      if (score > bestScore) {
        bestScore = score;
        bestMatch = strip.trackName;
      }
    }
    if (bestMatch) return bestMatch;

    // No match – keep original
    return aiName;
  }

  // ── Anti-Hallucination Guard ──────────────────────────────────────────────

  private validateProposalAgainstStrips(
    input: Record<string, unknown>,
    tracks: TrackDescriptor[],
    isSilentPlayback?: boolean
  ): { proposal: MixActionProposal; warnings: string[] } {
    const warnings: string[] = [];
    const rawDeltas = (input.deltas as Record<string, unknown>[]) ?? [];

    let filteredDeltas = rawDeltas;
    if (isSilentPlayback) {
      filteredDeltas = rawDeltas.filter((d) => {
        const param = String(d.parameterName ?? '').toLowerCase();
        const isFader =
          param.includes('volume') ||
          param.includes('fader') ||
          param.includes('pegel') ||
          param.includes('gain');
        const targetVal = Number(d.targetValue ?? 0);
        const deltaVal = Number(d.deltaDb ?? d.delta ?? 0);
        if (isFader && (targetVal <= -50 || deltaVal < -20 || targetVal === -100)) {
          return false;
        }
        return true;
      });
    }

    const sanitizedDeltas = filteredDeltas.map((d) => {
      const delta = { ...(d as any) } as any;

      // ── Dynamic Track Name Resolution ─────────────────────────────────────
      // Resolve LLM-generated / MCU-truncated track names to canonical DAW names
      if (delta.trackName && typeof delta.trackName === 'string') {
        const resolved = this.resolveCanonicalTrackName(delta.trackName);
        if (resolved !== delta.trackName) {
          warnings.push(
            `ℹ️ Spurname „${delta.trackName}" → „${resolved}" aufgelöst (dynamische Session-Namensauflösung).`
          );
          delta.trackName = resolved;
        }
      }

      // ── Channel-Strip Parameter Guard (Punkt 1) ───────────────────────────
      const paramNameStr = String(delta.parameterName ?? delta.parameter ?? '').toLowerCase().trim();
      const pluginNameStr = typeof delta.pluginName === 'string' ? delta.pluginName.trim() : undefined;

      const isChannelStripParam = (param: string, plugin?: string) =>
        ['pan', 'fader_db', 'fader', 'volume', 'pegel', 'mute', 'solo'].includes(param.toLowerCase()) ||
        plugin?.toLowerCase() === 'mixer';

      if (isChannelStripParam(paramNameStr, pluginNameStr)) {
        delta.pluginName = undefined;
        delta.slotIndex = undefined;

        const isMasterTrack = ['stereo out', 'master', 'output 1-2', 'main'].some((m) =>
          String(delta.trackName ?? '').toLowerCase().includes(m)
        );

        if (paramNameStr === 'fader_db' || paramNameStr === 'fader' || paramNameStr === 'volume') {
          let propVal = Number(delta.proposedValue ?? 0);
          const curVal = Number(delta.currentValue ?? 0);

          // 1. Master ceiling: MUST NOT exceed 0.0 dB
          if (isMasterTrack && propVal > 0.0) {
            warnings.push(
              `🛡️ Acoustic Shield: Master-Fader auf max. 0.0 dB gedeckelt (vorgeschlagen: ${propVal.toFixed(1)} dB).`
            );
            propVal = 0.0;
          }

          // 2. Track ceiling: MUST NOT exceed +6.0 dB
          if (propVal > 6.0) {
            propVal = 6.0;
          }

          // 3. Step jump: max +3.0 dB increase per adjustment
          if (propVal - curVal > 3.0) {
            warnings.push(
              `🛡️ Acoustic Shield: Pegelsprung auf Spur „${delta.trackName}" auf +3.0 dB begrenzt.`
            );
            propVal = curVal + 3.0;
          }

          delta.proposedValue = Math.round(propVal * 10) / 10;
        }

        return delta;
      }

      // ── Plugin Slot Matching ───────────────────────────────────────────────
      if (delta.pluginName && delta.trackName && this.fetchedStrips) {
        const strip = this.fetchedStrips.find(
          (s) =>
            s.trackName.toLowerCase().includes((delta.trackName as string).toLowerCase()) ||
            (delta.trackName as string).toLowerCase().includes(s.trackName.toLowerCase())
        );
        if (strip) {
          // 1. Sortiere Inserts strikt aufsteigend nach physischem Slot (1 bis 15)
          const inserts = [...(strip.inserts ?? [])].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
          const pluginNameLower = String(delta.pluginName).toLowerCase().trim();
          const paramNameLower = String(delta.parameterName ?? '').toLowerCase().trim();

          // 2. Priorisiertes Matching:
          // Prio 1: Exakter Wortabgleich (z. B. "comp" === "comp" oder "compressor" === "compressor")
          let matchedInsert = inserts.find(
            (ins) => ins.name.toLowerCase().trim() === pluginNameLower
          );

          // Prio 2: Typen- und Familien-Abgleich (z. B. "Compressor" matcht "Comp", NICHT "Glow" oder "Limit")
          if (!matchedInsert) {
            const isCompQuery =
              pluginNameLower.includes('comp') ||
              pluginNameLower.includes('dynamics') ||
              paramNameLower.includes('threshold') ||
              paramNameLower.includes('ratio') ||
              paramNameLower.includes('attack') ||
              paramNameLower.includes('release');
            const isEqQuery =
              pluginNameLower.includes('eq') ||
              pluginNameLower.includes('equalizer') ||
              paramNameLower.includes('freq') ||
              paramNameLower.includes('gain') ||
              paramNameLower.includes('shelf') ||
              paramNameLower.includes('peak') ||
              paramNameLower.includes('cut') ||
              paramNameLower.includes('band') ||
              paramNameLower.includes('q');
            const isLimitQuery = pluginNameLower.includes('limit');
            const isGlowQuery = pluginNameLower.includes('glow');
            const isPhatQuery = pluginNameLower.includes('phat');
            const isAmpQuery = pluginNameLower.includes('amp');

            if (isCompQuery && !isLimitQuery && !isGlowQuery && !isPhatQuery) {
              // Nimm das ERSTE gefundene Kompressor-Plugin von oben nach unten (z. B. Slot 2 "Comp")
              matchedInsert = inserts.find((ins) => {
                const n = ins.name.toLowerCase();
                return (n.includes('comp') || n.includes('compressor')) && !n.includes('glow') && !n.includes('limit');
              });
            } else if (isEqQuery) {
              matchedInsert = inserts.find((ins) => {
                const n = ins.name.toLowerCase();
                return n.includes('eq') || n.includes('equalizer');
              });
            } else if (isLimitQuery) {
              matchedInsert = inserts.find((ins) => ins.name.toLowerCase().includes('limit'));
            } else if (isGlowQuery) {
              matchedInsert = inserts.find((ins) => ins.name.toLowerCase().includes('glow'));
            } else if (isPhatQuery) {
              matchedInsert = inserts.find((ins) => ins.name.toLowerCase().includes('phat'));
            } else if (isAmpQuery) {
              matchedInsert = inserts.find((ins) => ins.name.toLowerCase().includes('amp'));
            }
          }

          // Prio 3: Substring-Match (von oben nach unten)
          if (!matchedInsert) {
            matchedInsert = inserts.find(
              (ins) =>
                ins.name.toLowerCase().includes(pluginNameLower) ||
                (pluginNameLower.length >= 4 && pluginNameLower.includes(ins.name.toLowerCase()))
            );
          }

          if (matchedInsert) {
            // ECHTER 1-basierter Slot-Index gefunden! IMMER überschreiben/korrigieren!
            if (delta.slotIndex !== matchedInsert.slot) {
              warnings.push(
                `ℹ️ Slot für "${delta.pluginName}" auf Spur "${strip.trackName}" auf realen Slot ${matchedInsert.slot} (${matchedInsert.name}) korrigiert.`
              );
              delta.slotIndex = matchedInsert.slot;
            }
            delta.pluginName = matchedInsert.name;
          } else if (delta.pluginName !== 'Master Fader') {
            if (inserts.length > 0) {
              warnings.push(
                `⚠️ Plugin "${delta.pluginName}" nicht auf Spur "${strip.trackName}" vorhanden. Verfügbare Inserts: ${inserts.map((i) => `${i.name} (Slot ${i.slot})`).join(', ')}.`
              );
              if (delta.slotIndex === undefined || delta.slotIndex === 0) {
                delta.slotIndex = inserts[0].slot;
              }
            } else {
              warnings.push(
                `⚠️ Plugin "${delta.pluginName}" nicht auf Spur "${strip.trackName}" vorhanden (Spur hat keine Inserts).`
              );
            }
          }
        }
      }

      return delta;
    });

    const proposal: MixActionProposal = {
      id: `prop_${Date.now()}_agent`,
      timestamp: Date.now(),
      category: (input.category as any) ?? 'eq_tonal_balance',
      title: (input.title as string) ?? 'Mix Adjustment',
      rationale: (input.rationale as string) ?? '',
      confidenceScore: (input.confidenceScore as number) ?? 0.9,
      deltas: sanitizedDeltas,
      status: 'pending',
      sidechainRoute: (input.sidechainRoute as any) ?? undefined
    };

    return { proposal, warnings };
  }

  // ── Gemini call with proactive key rotation, pacing & resilient 503 fallback ──

  /**
   * Calls model.generateContent({ contents }) with proactive key rotation,
   * 80% quota capping (4 RPM), 1.200 ms pacing, and automatic 503 model fallback to gemini-3.5-flash-lite / gemini-3.5-flash.
   */
  private async generateContentWithRetry(
    systemInstruction: string,
    contents: GeminiContent[],
    signal?: AbortSignal
  ): Promise<any> {
    const maxAttempts = Math.max(3, this.apiKeys.length * 2);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      this.checkAborted(signal);

      // Pacing-Bremse zwischen Turns: Vor JEDEM API-Aufruf an das Modell MUSS ein Mindestabstand von 1.500 ms eingehalten werden
      await new Promise((resolve) => setTimeout(resolve, 1500));

      // Proaktives Multi-Key Round-Robin & Pacing
      const key = await this.getNextKeyWithPacing(signal);

      try {
        const genAI = new GoogleGenerativeAI(key);
        const model = genAI.getGenerativeModel({
          model: this.activeModel,
          systemInstruction,
          tools: [
            {
              functionDeclarations: [
                TOOL_LIST_TRACKS,
                TOOL_AUDITION_REGION,
                TOOL_SET_TRACK_STATE,
                TOOL_PROPOSE
              ]
            }
          ]
        });

        const result = await model.generateContent({ contents: contents as any });
        this.checkAborted(signal);
        return result.response;
      } catch (err) {
        if (signal?.aborted || String(err).includes('Vom Benutzer abgebrochen')) {
          throw new Error('Vom Benutzer abgebrochen.');
        }

        const msg = String(err);
        const is503 = msg.includes('503') || msg.includes('overloaded') || msg.includes('Service Unavailable') || msg.includes('The model is overloaded');
        const is429 =
          msg.includes('429') ||
          msg.includes('ResourceExhausted') ||
          msg.includes('high demand') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('quota');
        const isQuotaOrOverload = is503 || is429;

        // Resilienter Modell-Fallback bei 503 ServiceUnavailable (Kaskade: 3.8-flash -> 3.5-flash-lite -> 3.5-flash)
        if (is503) {
          if (this.activeModel !== 'gemini-3.5-flash-lite' && this.activeModel !== 'gemini-3.5-flash') {
            const prevModel = this.activeModel;
            this.activeModel = 'gemini-3.5-flash-lite';
            const fallbackStep = this.addStep(
              '🔄',
              `${prevModel} überlastet · Wechsle automatisch auf ${this.activeModel}...`
            );
            await agentDelay(800, signal);
            this.resolveStep(fallbackStep, `Auf ${this.activeModel} umgeschaltet`);
            continue;
          } else if (this.activeModel === 'gemini-3.5-flash-lite') {
            const prevModel = this.activeModel;
            this.activeModel = 'gemini-3.5-flash';
            const fallbackStep = this.addStep(
              '🔄',
              `${prevModel} überlastet · Wechsle automatisch auf ${this.activeModel}...`
            );
            await agentDelay(800, signal);
            this.resolveStep(fallbackStep, `Auf ${this.activeModel} umgeschaltet`);
            continue;
          }
        }

        if (isQuotaOrOverload && attempt < maxAttempts - 1) {
          const waitMs = is503
            ? Math.floor(Math.random() * 1000) + 1500
            : (attempt === 0 ? 1500 : 2500);

          const stepLabel = is503
            ? `Modell überlastet (503) · Jitter (${(waitMs / 1000).toFixed(1)}s) & Key-Wechsel...`
            : `API-Quota erreicht (429) · Wechsle Key & Cooldown (${(waitMs / 1000).toFixed(1)}s)...`;

          const quotaStep = this.addStep('⏳', stepLabel);
          await agentDelay(waitMs, signal);
          this.resolveStep(quotaStep, 'Weiter mit nächstem Key');
          continue;
        }

        if (isQuotaOrOverload) {
          throw new Error('API-Quota oder Modell-Kapazität erschöpft (503/429). Bitte warte kurz vor der nächsten Anfrage.');
        }

        throw err;
      }
    }

    throw new Error('API-Quota für alle konfigurierten Keys erschöpft. Bitte warte kurz vor der nächsten Anfrage.');
  }

  // ── Main Run Loop ─────────────────────────────────────────────────────────

  async run(
    userPrompt: string,
    telemetry: MetrologyTelemetryFrame | null,
    tracks: TrackDescriptor[],
    context?: MixAnalysisContext,
    signal?: AbortSignal
  ): Promise<AgentRunResult> {
    const startTime = performance.now();
    const activeSignal = signal ?? (context as any)?.signal;
    this.checkAborted(activeSignal);

    this.steps = [];
    this.fetchedStrips = null;

    if (this.apiKeys.length === 0) {
      return {
        assistantText: '⚠️ Kein Gemini API-Key konfiguriert.',
        steps: this.steps
      };
    }

    this.activeModel = this.cfg.modelName || 'gemini-3.8-flash';
    const systemInstruction = buildAgentSystemPrompt(context);

    // ── Zero-Turn Local Prefetching (0 API tokens, 0ms latency) ──────────────
    const prefetchStep = this.addStep('⚡', 'Session-Kontext & Spuren lokal vorbereiten');
    const rawStrips = await this.prefetchChannelStrips(tracks);
    this.fetchedStrips = rawStrips;

    // Striktes Pruning des Session-Kontexts (Token-Diät: < 1.200 Tokens)
    const compactStrips = rawStrips.map((s) => ({
      t: s.trackName,
      db: typeof s.faderDb === 'number' ? Math.round(s.faderDb * 10) / 10 : 0.0,
      pan: typeof s.pan === 'number' ? s.pan : 0,
      fx: (s.inserts || []).map((i) => i.name).filter(Boolean)
    }));

    this.resolveStep(prefetchStep, `${compactStrips.length} Spuren ultra-kompakt bereitgestellt`);

    // ── Punkt 2: Deterministische Lokale Audition VOR dem ersten API-Call ─────
    const curTelemetry = this.cfg.getTelemetry?.() ?? telemetry;
    const isCurrentlySilent = !curTelemetry || (curTelemetry.loudness?.momentaryLufs ?? -70.0) < -50;
    const auditionIntent = parseAuditionIntent(userPrompt, isCurrentlySilent);
    let auditionExecuted = false;
    let detectedStartBar: number | undefined = auditionIntent?.startBar;
    let detectedEndBar: number | undefined = auditionIntent?.endBar;

    let peakFrameDuringAudition: MetrologyTelemetryFrame | null = null;
    let peakLufsDuringAudition = -100;

    if (auditionIntent) {
      const { startBar, endBar, durationSeconds } = auditionIntent;
      const stepLabel = startBar >= 1
        ? (endBar && endBar > startBar
            ? `Wiedergabe Takt ${startBar} bis ${endBar} · ${durationSeconds}s`
            : `Wiedergabe Takt ${startBar} · ${durationSeconds}s`)
        : `Wiedergabe ab aktueller Position · ${durationSeconds}s`;
      const auditionStep = this.addStep('👂', stepLabel);

      // Kontinuierliches Polling alle 80ms während des Audition-Playbacks,
      // um echte Signal- und Spektraldaten vor dem 'transport-stop' zu sichern
      const sampleInterval = setInterval(() => {
        const frame = this.cfg.getTelemetry?.();
        if (frame?.loudness?.momentaryLufs !== undefined) {
          if (frame.loudness.momentaryLufs > peakLufsDuringAudition) {
            peakLufsDuringAudition = frame.loudness.momentaryLufs;
            peakFrameDuringAudition = frame;
          }
        }
      }, 80);

      try {
        await this.cfg.invokeTauri('audition_region', {
          startBar,
          endBar: endBar && endBar > startBar ? endBar : undefined,
          durationSeconds
        });
        this.resolveStep(auditionStep, `Audition abgeschlossen (${durationSeconds}s) · Telemetrie erfasst`);
        auditionExecuted = true;
      } catch (err) {
        console.warn('⚠️ [AgentRunner] Lokale Audition fehlgeschlagen:', err);
        this.resolveStep(auditionStep, `Audition übersprungen (${String(err)})`);
      } finally {
        clearInterval(sampleInterval);
      }
    }

    // Frische Telemetriedaten direkt nach lokalem Playback erfassen.
    // Falls nach 'transport-stop' der Pegel bereits auf Stille (-INF) abgefallen ist,
    // nutzen wir das während der aktiven Audition-Wiedergabe erfasste Peak-Frame.
    let liveTelem = this.cfg.getTelemetry?.() ?? telemetry;
    if (peakFrameDuringAudition && (!liveTelem || (liveTelem.loudness?.momentaryLufs ?? -70.0) < -50)) {
      liveTelem = peakFrameDuringAudition;
    }

    const compactTelemetry = liveTelem
      ? {
          lufs: Math.round((liveTelem.loudness?.momentaryLufs ?? -70.0) * 10) / 10,
          tp: Math.round(
            ((typeof liveTelem.loudness?.truePeakDb === 'number'
              ? liveTelem.loudness.truePeakDb
              : liveTelem.loudness?.truePeakDb?.left) ?? -1.0) * 10
          ) / 10,
          corr: Math.round((liveTelem.dynamics?.stereoCorrelation ?? 1.0) * 100) / 100,
          crest: Math.round((liveTelem.dynamics?.crestFactorDb ?? 10.0) * 10) / 10
        }
      : null;

    // ── Single-Turn API-Call Vorbereitung (Exakt 1 Request) ───────────────────
    const effectiveScope: TargetScope = context?.targetScope ?? 'mix_bus';
    const genreId: GenreProfileId = (context?.genre as GenreProfileId) || 'pop_radio';
    const targetProfile: TargetProfile = resolveTargetProfile(
      genreId,
      effectiveScope,
      context?.targetProfile
    );
    const activeTrack = context?.activeMeterTrack || (effectiveScope === 'mix_bus' ? 'Stereo Out' : 'Active Channel');
    const s = targetProfile.spectralTargets;

    // ── 32-Band Soll-Kurve & Spektral-Delta-Analyse (Ist vs. Soll / Referenz) ──
    const hasReferenceTrack = Boolean(
      context?.referenceTrack?.frequencyBands &&
      context.referenceTrack.frequencyBands.length >= 32
    );
    const targetCurve32 = hasReferenceTrack
      ? context!.referenceTrack!.frequencyBands
      : calculateTargetCurve32Bands(genreId, effectiveScope);
    const targetLabel = hasReferenceTrack
      ? `REFERENZ-TRACK "${context!.referenceTrack!.name}"`
      : `SOLL-KURVE (${targetProfile.name})`;

    const spectralAnalysis = computeSpectralTargetAnalysis(
      liveTelem?.spectrum?.frequencyBands,
      targetCurve32,
      liveTelem?.spectrum?.spectralResonances,
      targetLabel
    );

    const isSilentSignal = !compactTelemetry || compactTelemetry.lufs < -60;

    let historyContext = '';
    if (context?.recentMessages && context.recentMessages.length > 0) {
      dialogueMemory.syncFromMessages(context.recentMessages, activeTrack);
      historyContext = dialogueMemory.toPromptContext();
    } else {
      historyContext = dialogueMemory.toPromptContext();
    }

    // Sprint 3: Journal + Dialog-Gedächtnis + DAW-Drift-Warnungen als System-Prompt-Block.
    // Das Dialog-Gedächtnis steckt bereits im Block, daher kein doppelter historyContext.
    const sessionMemoryBlock = buildSessionMemoryBlock(compactStrips);
    if (sessionMemoryBlock) {
      historyContext = '';
    }
    const effectiveSystemInstruction = systemInstruction + sessionMemoryBlock;

    const detectedDrums = compactStrips?.find((t) => /drum|kick|beat|moreki|motown/i.test(t.t))?.t;
    const detectedBass = compactStrips?.find((t) => /bass|sub|foundation/i.test(t.t))?.t;
    const dynamicStemHint = (detectedDrums && detectedBass)
      ? `- Dynamic Low-End Relationship: Trigger '${detectedDrums}' -> Ducking Target '${detectedBass}' via 'sidechainRoute'.\n`
      : '';

    const isSingleElementRequest = effectiveScope !== 'mix_bus' || /snare|kick|vocal|bass|piano|guitar|hi[- ]?hat|spitz|scharf|zu laut|zu leise/i.test(userPrompt);

    const targetKind = hasReferenceTrack ? `REFERENZ-TRACK ('${context!.referenceTrack!.name}')` : 'SOLL-KURVE';
    const spectralDirective = spectralAnalysis.maxExcessPeak
      ? `\nCRITICAL TARGET-KOMPENSATION (${hasReferenceTrack ? 'REFERENZ-TRACK' : 'SOLL-KURVE'} - MANDATORY):\n` +
        `- Das gemessene RTA-Spektrum liegt bei ${spectralAnalysis.maxExcessPeak.freqHz} Hz um +${spectralAnalysis.maxExcessPeak.deltaDb} dB ÜBER DEM/DER ${targetKind}!\n` +
        `- Der Benutzer fordert ausdrücklich, sich genau nach ${hasReferenceTrack ? `dem geladenen Referenz-Track ('${context!.referenceTrack!.name}')` : 'der Soll-Kurve'} zu richten.\n` +
        `- DU MUSST diesen Überhang gezielt kompensieren:\n` +
        `  * Auf der entsprechenden Spur (z. B. Bass-Spur / fokussiertes Instrument) einen gezielten Bell-Cut im Channel EQ ('peak_1_gain' oder 'peak_2_gain' bei ca. ${spectralAnalysis.maxExcessPeak.freqHz} Hz) um ca. -${Math.min(12, Math.round(spectralAnalysis.maxExcessPeak.deltaDb * 0.8 * 10) / 10)} dB bis -${Math.min(12, Math.round(spectralAnalysis.maxExcessPeak.deltaDb * 10) / 10)} dB ansetzen.\n` +
        `  * Falls der gesamte Bassbereich übersteuert, senke 'fader_db' der Spur um 2 bis 4 dB ab.\n` +
        `  * Falls Sub-Bass unter 35 Hz übersteuert, setze 'low_cut_frequency' auf 30-40 Hz.\n` +
        `- Die Aussteuerung muss das Signal genau auf das Niveau ${hasReferenceTrack ? 'des Referenz-Tracks' : 'der Soll-Kurve'} bringen!\n`
      : '';

    const mixDirective = isSingleElementRequest
      ? `CRITICAL MIXING DIRECTIVE (MANDATORY):\n` +
        `- Targeted Single-Element Surgery (Minimum Viable Intervention): Propose 1 to 3 surgical, high-impact deltas addressing the specific issue without unnecessarily altering unaffected tracks or bands.\n` +
        `- NEVER edit a summing bus (like 'Drums' or 'VOX') if the issue belongs to an individual instrument (like 'Snare' or 'Lead Vocal')! Operate directly on the child track.\n` +
        `- Time/Spatial Effects: If adjusting reverb/delay, adjust 'set_send_level' on the track rather than the bus return fader.\n`
      : `CRITICAL MIXING DIRECTIVE (MANDATORY):\n` +
        `- You MUST generate a comprehensive, professional ActionCard via \`propose_mix_adjustment\` with multiple discrete deltas (3 to 6 targeted deltas) distributed across the actual tracks and insert plugins in the session (Channel EQ, Compressor, Fader, Pan, Sidechain).\n` +
        `- NEVER propose only a master fader boost! The master fader ('Stereo Out') MUST stay <= 0.0 dB.\n` +
        `- To achieve the target loudness and frequency envelope, balance the stems across the session, carve clashing frequencies via Channel EQ, control dynamics via Compressor, and configure 'sidechainRoute' where appropriate!\n` +
        dynamicStemHint;

    const initialUserText =
      historyContext +
      `Engineer request: "${userPrompt}"\n\n` +
      `ACTIVE MONITORING POINT: Track '${activeTrack}' (Scope: ${effectiveScope})\n\n` +
      `SESSION CONTEXT (PREFETCHED):\n` +
      `- Active Target Corridor: ${targetProfile.name} (Scope: ${effectiveScope}, Target LUFS: ${targetProfile.targetIntegratedLufs.toFixed(1)} LUFS, Crest: ${targetProfile.crestFactorRange.min.toFixed(1)}-${targetProfile.crestFactorRange.max.toFixed(1)} dB)\n` +
      (hasReferenceTrack
        ? `- Active Reference Track: "${context!.referenceTrack!.name}" (Target LUFS: ${context!.referenceTrack!.integratedLufs.toFixed(1)} LUFS, TruePeak: ${context!.referenceTrack!.truePeakDb.toFixed(1)} dBTP)\n`
        : '') +
      `- Target Spectral Offsets: Sub-Bass (${s.subBassDb >= 0 ? '+' : ''}${s.subBassDb} dB), Bass (${s.bassDb >= 0 ? '+' : ''}${s.bassDb} dB), Low-Mid (${s.lowMidDb >= 0 ? '+' : ''}${s.lowMidDb} dB), High-Mid (${s.highMidDb >= 0 ? '+' : ''}${s.highMidDb} dB), Air (${s.airDb >= 0 ? '+' : ''}${s.airDb} dB)\n` +
      `- Tracks & Inserts: ${JSON.stringify(compactStrips)}\n` +
      `- Measured Metrology: ${compactTelemetry ? JSON.stringify(compactTelemetry) : 'Standby / Low Signal'}\n\n` +
      `${spectralAnalysis.reportText}\n\n` +
      `STRICT DIRECTIVE:\n` +
      mixDirective +
      spectralDirective +
      (auditionExecuted || !isSilentSignal
        ? `Audition has been completed. Live telemetry and RTA spectral analysis are attached above. You MUST respond with \`propose_mix_adjustment\` directly in this response!`
        : `Note: Measured audio telemetry indicates silence (< -60 LUFS). Ensure playback or audio regions are present in the DAW.`);

    // Turn 1 (User): initial user request with measured telemetry
    const contents: GeminiContent[] = [
      {
        role: 'user',
        parts: [{ text: initialUserText }]
      }
    ];

    let lastText = '';
    let finalProposal: MixActionProposal | undefined;
    const allWarnings: string[] = [];
    const maxTurns = 4;
    let totalToolCalls = 0;
    const MAX_TOOL_CALLS = 4;
    let isSilentPlayback = false;

    let promptTokens = 0;
    let candidatesTokens = 0;
    let totalTokens = 0;
    let turnsCount = 0;

    try {
      for (let iteration = 0; iteration < maxTurns; iteration++) {
        this.checkAborted(activeSignal);

        const response = await this.generateContentWithRetry(
          effectiveSystemInstruction,
          contents,
          activeSignal
        );

        this.checkAborted(activeSignal);

        // Track token usage immediately into session state
        turnsCount++;
        if (response.usageMetadata) {
          const p = response.usageMetadata.promptTokenCount ?? 0;
          const c = response.usageMetadata.candidatesTokenCount ?? 0;
          promptTokens += p;
          candidatesTokens += c;
          totalTokens = promptTokens + candidatesTokens;

          AgentRunner.cumulativePromptTokens += p;
          AgentRunner.cumulativeCandidatesTokens += c;
          AgentRunner.cumulativeSessionTokens += (p + c);
          AgentRunner.cumulativeTurnsCount += 1;
        }

        const currentUsage: AgentUsageStats = {
          promptTokenCount: AgentRunner.cumulativePromptTokens,
          candidatesTokenCount: AgentRunner.cumulativeCandidatesTokens,
          totalTokenCount: AgentRunner.cumulativeSessionTokens,
          durationMs: Math.round(performance.now() - startTime),
          turnsCount: AgentRunner.cumulativeTurnsCount,
          model: this.activeModel,
          activeKeyCount: this.apiKeys.length,
          estimatedCostUsd:
            AgentRunner.cumulativePromptTokens * 0.000000075 +
            AgentRunner.cumulativeCandidatesTokens * 0.0000003
        };

        try {
          this.cfg.onUsageUpdate?.(currentUsage);
        } catch (e) {
          console.warn('onUsageUpdate error:', e);
        }

        // Turn 2 (Model): Append candidate parts to contents
        const candidateContent = response.candidates?.[0]?.content;
        const modelParts = candidateContent?.parts ?? [];
        contents.push({
          role: 'model',
          parts: modelParts
        });

        // Collect text output from this model turn
        const textParts = modelParts.filter(
          (p: { text?: string }) => typeof p.text === 'string' && p.text.trim().length > 0
        );
        if (textParts.length > 0) {
          lastText = textParts.map((p: { text?: string }) => p.text ?? '').join('');
        }

        // Check for function calls
        const calls = response.functionCalls?.() ?? [];
        if (!calls || calls.length === 0) {
          // No more tool calls – model is finished
          break;
        }

        // ── Execute tools ──────────────────────────────────────────────────
        const functionResponses: Array<{ name: string; result: any }> = [];

        for (const call of calls) {
          this.checkAborted(activeSignal);

          if (totalToolCalls >= MAX_TOOL_CALLS) {
            functionResponses.push({
              name: call.name,
              result: JSON.stringify({
                notice: 'Tool-Limit erreicht. Bitte schließe deine Analyse ab und reiche den finalen Vorschlag ein.'
              })
            });
            continue;
          }
          totalToolCalls++;

          const args = (call.args ?? {}) as Record<string, unknown>;

          let toolResult: string;
          if (call.name === 'list_tracks') {
            toolResult = await this.executeListTracks();
          } else if (call.name === 'set_track_state') {
            toolResult = await this.executeSetTrackState(args, activeSignal);
          } else if (call.name === 'get_track_details') {
            toolResult = await this.executeGetTrackDetails(String(args.trackName ?? ''));
          } else if (call.name === 'audition_region') {
            auditionExecuted = true;
            const sb = Number(args.startBar ?? 1);
            const eb = args.endBar !== undefined ? Number(args.endBar) : (sb + 4);
            detectedStartBar = sb;
            detectedEndBar = eb;
            toolResult = await this.executeAuditionRegion(
              sb,
              args.endBar !== undefined ? Number(args.endBar) : undefined,
              args.durationSeconds !== undefined ? Number(args.durationSeconds) : undefined,
              activeSignal,
              userPrompt
            );
            const liveTelem = this.cfg.getTelemetry?.() ?? telemetry;
            const currentLufs = liveTelem?.loudness?.momentaryLufs ?? -70.0;
            // Echter Stille-Pegel nur bei < -45 LUFS:
            if (currentLufs < -45.0) {
              isSilentPlayback = true;
              toolResult = JSON.stringify({
                success: true,
                momentaryLufs: currentLufs,
                notice: 'Signalpegel sehr niedrig (< -45 LUFS). Falls Voranhebung gewünscht, schlage ein Fader-Delta vor.'
              });
            }
          } else if (call.name === 'propose_mix_adjustment') {
            const { proposal, warnings } = this.validateProposalAgainstStrips(
              args,
              tracks,
              isSilentPlayback
            );
            allWarnings.push(...warnings);
            finalProposal = normalizeProposal(proposal, tracks);
            if (finalProposal) {
              const start = (args.startBar !== undefined ? Number(args.startBar) : undefined) ?? detectedStartBar;
              const end = (args.endBar !== undefined ? Number(args.endBar) : undefined) ?? detectedEndBar ?? (start !== undefined ? start + 4 : undefined);
              if (start !== undefined) {
                finalProposal.startBar = start;
                finalProposal.endBar = end;
              }
              if (args.description && typeof args.description === 'string') {
                finalProposal.description = args.description;
              }
            }
            if (!lastText && finalProposal) {
              lastText = finalProposal.rationale || finalProposal.title || 'Vorschlag erfolgreich generiert.';
            }
            // Nach 'propose_mix_adjustment' wird die Schleife SOFORT beendet
            break;
          } else {
            toolResult = JSON.stringify({ error: `Unknown tool: ${call.name}` });
          }

          this.checkAborted(activeSignal);

          functionResponses.push({
            name: call.name,
            result: toolResult
          });

          // 300 ms inter-tool pause to spread quota load across the free tier
          await agentDelay(300, activeSignal);
        }

        if (finalProposal) {
          // Nach 'propose_mix_adjustment' wird die Schleife SOFORT beendet
          break;
        }

        // Turn 3 (Tool-Ergebnisse vom User):
        contents.push({
          role: 'user',
          parts: functionResponses.map((fr) => ({
            functionResponse: {
              name: fr.name,
              response: { result: fr.result }
            }
          }))
        });
      }
    } catch (err) {
      const fallbackUsage: AgentUsageStats = {
        promptTokenCount: AgentRunner.cumulativePromptTokens,
        candidatesTokenCount: AgentRunner.cumulativeCandidatesTokens,
        totalTokenCount: AgentRunner.cumulativeSessionTokens,
        durationMs: Math.round(performance.now() - startTime),
        turnsCount: AgentRunner.cumulativeTurnsCount,
        model: this.activeModel,
        activeKeyCount: this.apiKeys.length,
        estimatedCostUsd:
          AgentRunner.cumulativePromptTokens * 0.000000075 +
          AgentRunner.cumulativeCandidatesTokens * 0.0000003
      };
      try {
        this.cfg.onUsageUpdate?.(fallbackUsage);
      } catch {}

      if (activeSignal?.aborted || String(err).includes('Vom Benutzer abgebrochen')) {
        this.steps.forEach((s) => {
          if (s.status === 'running') {
            s.status = 'error';
            s.detail = s.detail ? `${s.detail} · Abgebrochen` : 'Abgebrochen';
          }
        });
        return {
          assistantText: '⏹ Vorgang vom Benutzer abgebrochen.',
          steps: this.steps,
          usage: fallbackUsage
        };
      }
      return {
        assistantText: `⚠️ Agent-Fehler: ${String(err)}`,
        steps: this.steps,
        usage: fallbackUsage
      };
    }

    const checkTelem = this.cfg.getTelemetry?.() ?? telemetry;
    if (auditionExecuted && (checkTelem?.loudness?.momentaryLufs ?? -70.0) < -45.0) {
      isSilentPlayback = true;
    }

    const warningText = allWarnings.length > 0 ? '\n\n' + allWarnings.join('\n') : '';
    const assistantText = (lastText.trim() || 'Agent hat die Analyse abgeschlossen.') + warningText;

    const durationMs = Math.round(performance.now() - startTime);
    const estimatedCostUsd =
      AgentRunner.cumulativePromptTokens * 0.000000075 +
      AgentRunner.cumulativeCandidatesTokens * 0.0000003;

    const usageStats: AgentUsageStats = {
      promptTokenCount: AgentRunner.cumulativePromptTokens,
      candidatesTokenCount: AgentRunner.cumulativeCandidatesTokens,
      totalTokenCount: AgentRunner.cumulativeSessionTokens,
      durationMs,
      turnsCount: AgentRunner.cumulativeTurnsCount,
      model: this.activeModel,
      activeKeyCount: this.apiKeys.length,
      estimatedCostUsd
    };

    try {
      this.cfg.onUsageUpdate?.(usageStats);
    } catch (e) {
      console.warn('onUsageUpdate error:', e);
    }

    if (finalProposal && finalProposal.startBar === undefined && detectedStartBar !== undefined) {
      finalProposal.startBar = detectedStartBar;
      finalProposal.endBar = detectedEndBar ?? (detectedStartBar + 4);
    }

    // Sprint 2: Dialog-Runde deterministisch in dialogueMemory protokollieren
    try {
      dialogueMemory.addTurn(userPrompt, assistantText, {
        monitoringTrack: activeTrack,
        appliedActionIds: finalProposal?.id ? [finalProposal.id] : undefined
      });
    } catch (dmErr) {
      console.warn('[AgentRunner] Fehler beim Aktualisieren von dialogueMemory:', dmErr);
    }

    return {
      assistantText,
      proposal: finalProposal,
      steps: this.steps,
      usage: usageStats
    };
  }
}

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

function agentDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error('Vom Benutzer abgebrochen.'));
    }
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Vom Benutzer abgebrochen.'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function buildAgentSystemPrompt(context?: MixAnalysisContext): string {
  const activeScope = context?.targetScope ?? 'mix_bus';
  const activeTrack = context?.activeMeterTrack || (activeScope === 'mix_bus' ? 'Stereo Out' : 'Active Channel');
  const isMaster = activeScope === 'mix_bus';

  let skillDirectives = '';
  if (context?.activeSkill) {
    const sk = context.activeSkill;
    skillDirectives =
      `\n## ACTIVE MIXING SKILL: "${sk.name}" (${sk.version}, Category: ${sk.category.toUpperCase()})\n` +
      `- ⭐ QUICKSTART DIRECTIVE: "${sk.prompts.quickstart}"\n` +
      `- 🛠️ WORKSHOP DIRECTIVE: "${sk.prompts.workshop}"\n` +
      `- 🎯 METROLOGY TARGETS: Integrated LUFS: ${sk.metrologyTargets.integratedLufs.toFixed(1)} LUFS (Toleranz: ±${sk.metrologyTargets.toleranceLufs.toFixed(1)} LUFS), Crest: ${sk.metrologyTargets.crestFactor.min.toFixed(1)}-${sk.metrologyTargets.crestFactor.max.toFixed(1)} dB, Max True Peak: ${sk.metrologyTargets.maxTruePeakDb.toFixed(1)} dBTP\n` +
      (sk.preferredChain && sk.preferredChain.length > 0
        ? `- 🎛️ PREFERRED PROCESSING CHAIN:\n` +
          sk.preferredChain
            .map((slot, i) => `  ${i + 1}. [${slot.slotType.toUpperCase()}] ${slot.preferredPluginHint || 'DAW Plugin'}: ${slot.typicalRules.join('; ')}`)
            .join('\n') + '\n'
        : '');
  }

  const scopeSafeguards = isMaster
    ? `## ACTIVE MONITORING POINT & HOLISTIC SESSION MIXING RULES:\n` +
      `ACTIVE MONITORING POINT: Track '${activeTrack}' (Scope: ${activeScope})\n` +
      `- Du bewertest hier die Akustik des gesamten Summenmixes (Master / Stereo Out).\n` +
      `- KRITISCHES TONINGENIEUR-VERBOT: Schlage NIEMALS isoliert nur eine Fader-Änderung auf dem Master ('Stereo Out') vor!\n` +
      `  * Der Master-Fader dient dem Headroom und darf NIEMALS über 0.0 dB angehoben werden (Acoustic Shock Shield).\n` +
      `- Um den Ziel-Sound (LUFS, Frequenzbalance, Dichte, Punch) zu formen, MUSST DU DIE EINZELSPUREN (Stems) und deren Insert-Plugins aufeinander abstimmen!\n` +
      `- Erstelle EINE UMFANGREICHE, GANZHEITLICHE ACTIONCARD mit 3 bis 6 aufeinander abgestimmten Anpassungen über die echten Spuren und Plugins im Projekt:\n` +
      `  1. Einzelspur-Balance & Panning: Lautstärke (fader_db) und Panorama (pan) der Spuren (Drums/Percussion, Bass, Harmonie/Keys, Vocals) abstimmen.\n` +
      `  2. Frequenzbereinigung (Channel EQ):\n` +
      `     * High-Pass Filter (low_cut_frequency: 80-120 Hz) auf Tasteninstrumenten, Gitarren und Vocals, um den Sub-Bassbereich für Kick und Bass freizuschaufeln.\n` +
      `     * Mulm-/Resonanz-Absenkung (peak_1_gain oder peak_2_gain bei 250-400 Hz) auf basslastigen oder dichten Spuren um -1.5 bis -3.0 dB.\n` +
      `     * Präsenz/Air dezent anheben (peak_3_gain oder high_shelf_gain bei 3-10 kHz).\n` +
      `  3. Dynamik & Verdichtung (Compressor): Threshold (-12 bis -20 dB), Ratio (2:1 bis 4:1) und Attack/Release auf Drums und Bass anpassen.\n` +
      `  4. Sidechain-Ducking & Maskenreduktion: Wenn Kick/Drums und Bass im Projekt existieren, schlage Sidechain-Ducking vor via 'sidechainRoute' (Receiver: Bass-Kompressor, Trigger: Kick/Drums)!\n`
    : `## ACTIVE MONITORING POINT & SCOPE SAFEGUARDS:\n` +
      `ACTIVE MONITORING POINT: Track '${activeTrack}' (Scope: ${activeScope})\n` +
      `- KRITISCHE REGEL: Du hörst aktuell NUR DIESES EINZELSIGNAL / DIESE SUBGRUPPE ('${activeTrack}')!\n` +
      `- Fordere NIEMALS Master-Mix-Lautheit (-12 LUFS) für Einzelsignale. Normale Spurpegel liegen gesund zwischen -18 und -28 LUFS.\n` +
      `- Rüge NIEMALS fehlende Frequenzbereiche, die für dieses Instrument unnatürlich wären (z. B. kein Sub-Bass auf Vocals, Keys oder Akustikgitarre; keine Höhen über 10 kHz auf Bass).\n` +
      `- Wenn der Nutzer nach dem Zusammenspiel mit anderen Spuren fragt: Erkläre präzise, wie dieses fokussierte Signal vorbereitet werden muss (z. B. gezielter EQ-Cut oder Sidechain-Ducking), um im Gesamtmix Platz zu schaffen.\n`;

  return (
    MIXING_BUDDY_SYSTEM_PROMPT +
    `\n\n` +
    skillDirectives +
    `\n` +
    scopeSafeguards +
    `\n## AGENTIC GOVERNOR & TURN RULES (STRICTLY ENFORCED)\n\n` +
    `1. TURN-BUDGET: You have a strict budget of maximum 4 turns (maxTurns = 4).\n` +
    `2. RECOMMENDED TURN SEQUENCE:\n` +
    `   - Turn 1: Capture session context & execute audition (if requested by user)\n` +
    `   - Turn 2: Inspect inserts/routing of target tracks\n` +
    `   - Turn 3: Generate final 'propose_mix_adjustment'\n` +
    `3. IMMEDIATELY TERMINATE: Once 'propose_mix_adjustment' is submitted, execution stops immediately.\n` +
    `4. GROUND-TRUTH NAMES: Always use exact track names AND exact plugin names directly from 'Tracks & Inserts' (e.g. 'Studio Grand', 'Channel EQ', 'Compressor'). NEVER invent plugin names (like 'Graph EQ') if that plugin is not present on the track! If an EQ is missing on a track, do not target EQ parameters on it; use fader/pan or note that 'Channel EQ' should be loaded.\n` +
    `5. STRICT AUDIO ENGINEER NOTATION & ZERO-FLUFF DIRECTIVE:\n` +
    `   In 'rationale' and 'description', start immediately with the surgical diagnosis and acoustic rationale (NO pleasantries, NO generic greetings).\n` +
    `   Format parameter changes strictly in before/after arrow notation: **<Parameter>**: <Vorher> → <Nachher> (e.g. **High Shelf Gain**: +10.0 dB → +4.0 dB).\n` +
    `   Highlight track names (e.g. **Studio Grand**) and frequency values in bold.\n`
  );
}

// --------------------------------------------------------------------------
// Internal types
// --------------------------------------------------------------------------

interface InsertInfo {
  slot: number;
  name: string;
}

interface ChannelStrip {
  trackName: string;
  faderDb?: number;
  pan?: number;
  inserts?: InsertInfo[];
}

export interface GeminiContent {
  role: 'user' | 'model';
  parts: any[];
}
