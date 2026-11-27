import React, { useState, useEffect } from 'react';
import { 
  X, Settings, Keyboard, Palette, Key, Sliders, Info, 
  Check, RefreshCw, Shield, AlertTriangle
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { FairShareModal } from './FairShareModal';

interface LicenseState {
  is_valid: boolean;
  tier: string;
  licensee: string;
  expires_at: string | null;
  offline_days_remaining: number;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTheme: 'dark' | 'light';
  onThemeChange: (theme: 'dark' | 'light') => void;
  currentZoom: number;
  onZoomChange: (zoom: number) => void;
  currentViewport: 'full' | 'sidecar' | 'mini';
  onViewportChange: (mode: 'full' | 'sidecar' | 'mini') => void;
  targetLufs: number;
  onTargetLufsChange?: (lufs: number) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  currentTheme,
  onThemeChange,
  currentZoom,
  onZoomChange,
  currentViewport,
  onViewportChange,
  targetLufs,
  onTargetLufsChange
}) => {
  const [activeTab, setActiveTab] = useState<'general' | 'shortcuts' | 'appearance' | 'license' | 'audio' | 'about'>('appearance');
  
  // Appearance local state
  const [selectedTheme, setSelectedTheme] = useState<'dark' | 'light'>(currentTheme);
  const [selectedZoom, setSelectedZoom] = useState<number>(currentZoom);
  const [selectedViewport, setSelectedViewport] = useState<'full' | 'sidecar' | 'mini'>(currentViewport);
  const [sidecarAlwaysOnTop, setSidecarAlwaysOnTop] = useState<boolean>(true);

  // General local state
  const [autoSaveSession, setAutoSaveSession] = useState<boolean>(true);
  const [safeVolumeCeiling, setSafeVolumeCeiling] = useState<boolean>(true);
  const [dawPolling, setDawPolling] = useState<boolean>(true);

  // Audio / Metrology local state
  const [lufsTarget, setLufsTarget] = useState<number>(targetLufs);
  const [maxTruePeakCeiling, setMaxTruePeakCeiling] = useState<number>(-1.0);

  // License state
  const [licenseKeyInput, setLicenseKeyInput] = useState<string>('');
  const [licenseState, setLicenseState] = useState<LicenseState | null>(null);
  const [licenseLoading, setLicenseLoading] = useState<boolean>(false);
  const [licenseFeedback, setLicenseFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showFairShareModal, setShowFairShareModal] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedTheme(currentTheme);
      setSelectedZoom(currentZoom);
      setSelectedViewport(currentViewport);
      setLufsTarget(targetLufs);
      
      const savedKey = localStorage.getItem('mixingbuddy-license-key') || '';
      setLicenseKeyInput(savedKey);
      fetchLicenseStatus();
    }
  }, [isOpen, currentTheme, currentZoom, currentViewport, targetLufs]);

  const fetchLicenseStatus = async () => {
    try {
      const status = await invoke<LicenseState>('get_license_status');
      setLicenseState(status);
    } catch (err) {
      console.warn('Could not fetch license status:', err);
    }
  };

  const handleVerifyLicense = async () => {
    if (!licenseKeyInput.trim()) {
      setLicenseFeedback({ type: 'error', message: 'Bitte gib einen gültigen Lizenzschlüssel ein.' });
      return;
    }
    setLicenseLoading(true);
    setLicenseFeedback(null);
    try {
      const res = await invoke<LicenseState>('verify_license', { key: licenseKeyInput.trim() });
      setLicenseState(res);
      localStorage.setItem('mixingbuddy-license-key', licenseKeyInput.trim());
      setLicenseFeedback({ type: 'success', message: 'Lizenz erfolgreich verifiziert! Vollversion ist aktiv.' });
    } catch (err: any) {
      setLicenseFeedback({ 
        type: 'error', 
        message: typeof err === 'string' ? err : 'Lizenzserver nicht erreichbar oder ungültiger Key. Offline-Grace aktiv.' 
      });
    } finally {
      setLicenseLoading(false);
    }
  };

  const handleSaveAndApply = () => {
    // Apply Appearance
    onThemeChange(selectedTheme);
    onZoomChange(selectedZoom);
    if (selectedViewport !== currentViewport) {
      onViewportChange(selectedViewport);
    }
    if (onTargetLufsChange && lufsTarget !== targetLufs) {
      onTargetLufsChange(lufsTarget);
    }

    // Persist to localStorage
    localStorage.setItem('mixingbuddy-theme', selectedTheme);
    localStorage.setItem('mixingbuddy-zoom', selectedZoom.toString());
    localStorage.setItem('mixingbuddy-viewport', selectedViewport);
    localStorage.setItem('mixingbuddy-sidecar-always-top', sidecarAlwaysOnTop ? '1' : '0');
    localStorage.setItem('mixingbuddy-autosave', autoSaveSession ? '1' : '0');
    localStorage.setItem('mixingbuddy-safe-volume', safeVolumeCeiling ? '1' : '0');

    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-fade-in">
      <div 
        className="relative w-full max-w-4xl max-h-[90vh] bg-[#121418] text-slate-100 rounded-2xl border border-slate-700/60 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/80 bg-slate-900/60 shrink-0">
          <div className="flex items-center gap-3">
            <span className="px-2.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider bg-blue-500/20 text-blue-400 border border-blue-500/30">
              Studio Preferences
            </span>
            <h3 className="text-base font-bold text-slate-100">
              Oszillation Mixing Buddy Einstellungen
            </h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors"
            title="Schließen"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 2-Pane Content Layout */}
        <div className="flex flex-1 min-h-[480px] overflow-hidden">
          {/* Left Navigation Tabs */}
          <nav className="w-56 border-r border-slate-800/80 bg-slate-950/40 p-3 space-y-1.5 shrink-0 select-none">
            <button
              type="button"
              onClick={() => setActiveTab('general')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'general'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Settings className="w-4 h-4 shrink-0" />
              <span>General</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('shortcuts')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'shortcuts'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Keyboard className="w-4 h-4 shrink-0" />
              <span>Shortcuts</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('appearance')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'appearance'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Palette className="w-4 h-4 shrink-0" />
              <span>Appearance</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('license')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'license'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Key className="w-4 h-4 shrink-0" />
              <span>Lizenz & Account</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('audio')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'audio'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Sliders className="w-4 h-4 shrink-0" />
              <span>Audio & Metrologie</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('about')}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${
                activeTab === 'about'
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'
              }`}
            >
              <Info className="w-4 h-4 shrink-0" />
              <span>About</span>
            </button>
          </nav>

          {/* Right Content Pane */}
          <div className="flex-1 p-6 overflow-y-auto space-y-6">
            {/* PANE: APPEARANCE */}
            {activeTab === 'appearance' && (
              <div className="space-y-6 animate-fade-in">
                {/* Design-Thema (Skin) */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Design-Thema (Skin)
                  </h4>
                  <div className="grid grid-cols-2 gap-4">
                    {/* Dark Theme Option */}
                    <div
                      onClick={() => setSelectedTheme('dark')}
                      className={`cursor-pointer rounded-2xl p-4 border transition-all flex flex-col gap-3 ${
                        selectedTheme === 'dark'
                          ? 'border-blue-500 bg-blue-950/20 ring-2 ring-blue-500/30'
                          : 'border-slate-800 bg-slate-900/40 hover:border-slate-700'
                      }`}
                    >
                      <div className="h-20 rounded-xl bg-[#0B0D11] border border-slate-800 p-2.5 flex flex-col justify-between shadow-inner">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-blue-500"></span>
                          <span className="w-12 h-2 rounded bg-slate-800"></span>
                        </div>
                        <div className="space-y-1">
                          <div className="w-full h-2 rounded bg-slate-800/80"></div>
                          <div className="w-2/3 h-2 rounded bg-blue-500/40"></div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">Pro Studio (Dark)</span>
                        {selectedTheme === 'dark' && <Check className="w-4 h-4 text-blue-400" />}
                      </div>
                    </div>

                    {/* Light Neumorphic Theme Option */}
                    <div
                      onClick={() => setSelectedTheme('light')}
                      className={`cursor-pointer rounded-2xl p-4 border transition-all flex flex-col gap-3 ${
                        selectedTheme === 'light'
                          ? 'border-blue-500 bg-blue-950/20 ring-2 ring-blue-500/30'
                          : 'border-slate-800 bg-slate-900/40 hover:border-slate-700'
                      }`}
                    >
                      <div className="h-20 rounded-xl bg-[#E0E5EC] border border-slate-300 p-2.5 flex flex-col justify-between shadow-inner">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-blue-600"></span>
                          <span className="w-12 h-2 rounded bg-slate-300"></span>
                        </div>
                        <div className="space-y-1">
                          <div className="w-full h-2 rounded bg-slate-300"></div>
                          <div className="w-2/3 h-2 rounded bg-blue-500/50"></div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-200">Neumorphic Soft (Light)</span>
                        {selectedTheme === 'light' && <Check className="w-4 h-4 text-blue-400" />}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Skalierung (Zoom) */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Skalierung (Zoom)
                  </h4>
                  <div className="inline-flex rounded-xl bg-slate-950/80 p-1 border border-slate-800">
                    {[0.85, 1.0, 1.15, 1.3, 1.5].map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => setSelectedZoom(z)}
                        className={`px-4 py-1.5 rounded-lg text-xs font-bold font-mono transition-all ${
                          selectedZoom === z
                            ? 'bg-blue-600 text-white shadow'
                            : 'text-slate-400 hover:text-slate-200 hover:bg-slate-900'
                        }`}
                      >
                        {z.toFixed(2).replace('.00', '.0')}x
                      </button>
                    ))}
                  </div>
                </div>

                {/* Fenster & Sidecar */}
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Standard-Fenstermodus
                  </h4>
                  <div className="grid grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={() => setSelectedViewport('full')}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        selectedViewport === 'full'
                          ? 'border-blue-500 bg-blue-950/20 text-white'
                          : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-bold text-xs flex items-center justify-between">
                        <span>Full Window</span>
                        {selectedViewport === 'full' && <Check className="w-3.5 h-3.5 text-blue-400" />}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">Zentriertes 1180x800 Studiofenster</p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedViewport('sidecar')}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        selectedViewport === 'sidecar'
                          ? 'border-blue-500 bg-blue-950/20 text-white'
                          : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-bold text-xs flex items-center justify-between">
                        <span>Sidecar (Rechts)</span>
                        {selectedViewport === 'sidecar' && <Check className="w-3.5 h-3.5 text-blue-400" />}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">Dockt rechts am Monitor neben der DAW</p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedViewport('mini')}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        selectedViewport === 'mini'
                          ? 'border-blue-500 bg-blue-950/20 text-white'
                          : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-bold text-xs flex items-center justify-between">
                        <span>Mini (Floating)</span>
                        {selectedViewport === 'mini' && <Check className="w-3.5 h-3.5 text-blue-400" />}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1">Kompaktes 450x620 Floating-Widget</p>
                    </button>
                  </div>

                  <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer pt-2 select-none">
                    <input
                      type="checkbox"
                      checked={sidecarAlwaysOnTop}
                      onChange={(e) => setSidecarAlwaysOnTop(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-0 accent-blue-500"
                    />
                    <span>Im Sidecar-Modus immer im Vordergrund halten (Always-on-Top)</span>
                  </label>
                </div>
              </div>
            )}

            {/* PANE: GENERAL */}
            {activeTab === 'general' && (
              <div className="space-y-5 animate-fade-in">
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    System & Speicher
                  </h4>
                  <label className="flex items-start gap-3 p-3 rounded-xl bg-slate-900/40 border border-slate-800/80 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoSaveSession}
                      onChange={(e) => setAutoSaveSession(e.target.checked)}
                      className="w-4 h-4 mt-0.5 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-0 accent-blue-500"
                    />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold text-slate-200">Hintergrund-Sitzungsvault aktivieren</div>
                      <p className="text-[11px] text-slate-400">Speichert automatisch alle 30 Sekunden Mix-Karten, Notizen und DAW-Snapshots ab.</p>
                    </div>
                  </label>
                </div>

                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Gehörschutz (Acoustic Shock Shield)
                  </h4>
                  <label className="flex items-start gap-3 p-3 rounded-xl bg-slate-900/40 border border-slate-800/80 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={safeVolumeCeiling}
                      onChange={(e) => setSafeVolumeCeiling(e.target.checked)}
                      className="w-4 h-4 mt-0.5 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-0 accent-blue-500"
                    />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold text-slate-200">Maximaler Pegelsprung +3.0 dB pro Befehl</div>
                      <p className="text-[11px] text-slate-400">Verhindert drastische Lautstärkesprünge durch KI-Vorschläge. Pegelabsenkungen bleiben unbegrenzt zulässig.</p>
                    </div>
                  </label>
                </div>

                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    DAW Auto-Erkennung
                  </h4>
                  <label className="flex items-start gap-3 p-3 rounded-xl bg-slate-900/40 border border-slate-800/80 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={dawPolling}
                      onChange={(e) => setDawPolling(e.target.checked)}
                      className="w-4 h-4 mt-0.5 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-0 accent-blue-500"
                    />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold text-slate-200">Kontinuierliches DAW-Monitoring (2s Intervall)</div>
                      <p className="text-[11px] text-slate-400">Erkennt automatisch Logic Pro, Nuendo, Cubase oder Studio One und verbindet den richtigen Adapter.</p>
                    </div>
                  </label>
                </div>
              </div>
            )}

            {/* PANE: SHORTCUTS */}
            {activeTab === 'shortcuts' && (
              <div className="space-y-4 animate-fade-in">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                  Globale Shortcuts & Hotkeys
                </h4>
                <div className="space-y-2">
                  <div className="flex items-center justify-between p-3 rounded-xl bg-slate-900/40 border border-slate-800">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-200">Sidecar-Fenster ein-/ausdocken</div>
                      <p className="text-[11px] text-slate-400">Schnellwechsel zwischen Full Window und rechts angedocktem Sidecar</p>
                    </div>
                    <kbd className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 font-mono text-xs border border-slate-700/80 shadow-sm">
                      ⌥ ⌘ S
                    </kbd>
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-xl bg-slate-900/40 border border-slate-800">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-200">A/B Listen Vergleich starten/stoppen</div>
                      <p className="text-[11px] text-slate-400">Schaltet das Live-Vorhören des aktuellen Vorschlags um</p>
                    </div>
                    <kbd className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 font-mono text-xs border border-slate-700/80 shadow-sm">
                      ⌥ ⌘ L
                    </kbd>
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-xl bg-slate-900/40 border border-slate-800">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-slate-200">Sprachbefehl (Push-to-Talk)</div>
                      <p className="text-[11px] text-slate-400">Aktiviert das Mikrofon für direkte Sprachanweisungen</p>
                    </div>
                    <kbd className="px-2.5 py-1 rounded bg-slate-800 text-slate-300 font-mono text-xs border border-slate-700/80 shadow-sm">
                      ⌥ ⌘ V
                    </kbd>
                  </div>
                </div>
              </div>
            )}

            {/* PANE: LICENSE */}
            {activeTab === 'license' && (
              <div className="space-y-5 animate-fade-in">
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Lizenzstatus & Aktivierung
                  </h4>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Gib deinen Oszillation Mixing Buddy Lizenzschlüssel ein, um die Pro-Funktionen freizuschalten.
                  </p>
                </div>

                {/* Status Card */}
                <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                      <span className="text-xs font-bold text-slate-100 uppercase tracking-wide font-mono">
                        {licenseState?.tier || 'Pro Subscription (Aktiv)'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400">
                      Lizenznehmer: <span className="text-slate-200 font-medium">{licenseState?.licensee || 'Licensed Studio Engineer'}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      Offline-Grace: {licenseState?.offline_days_remaining ?? 7} Tage verbleibend
                    </div>
                  </div>
                  <div className="px-3 py-1.5 rounded-lg bg-emerald-950/60 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5" />
                    <span>Aktiviert</span>
                  </div>
                </div>

                {/* License Input */}
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-300">Lizenzschlüssel eingeben</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={licenseKeyInput}
                      onChange={(e) => setLicenseKeyInput(e.target.value)}
                      placeholder="OMB-PRO-XXXX-XXXX-XXXX"
                      className="flex-1 bg-slate-950/80 border border-slate-700/80 rounded-xl px-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 font-mono focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      onClick={handleVerifyLicense}
                      disabled={licenseLoading}
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      {licenseLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Shield className="w-3.5 h-3.5" />}
                      <span>Verifizieren</span>
                    </button>
                  </div>

                  {licenseFeedback && (
                    <div className={`p-2.5 rounded-lg text-xs mt-2 flex items-center gap-2 ${
                      licenseFeedback.type === 'success'
                        ? 'bg-emerald-950/40 text-emerald-300 border border-emerald-500/30'
                        : 'bg-red-950/40 text-red-300 border border-red-500/30'
                    }`}>
                      {licenseFeedback.type === 'success' ? <Check className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                      <span>{licenseFeedback.message}</span>
                    </div>
                  )}
                </div>

                {/* Oszillation Fair-Share Community Entry */}
                <div className="p-4 rounded-xl bg-slate-900/50 border border-emerald-500/25 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <img
                      src="/fairshare-siegel.jpg"
                      alt="Oszillation Fair-Share Siegel"
                      className="w-8 h-8 rounded-full border border-emerald-500/40 object-cover shrink-0"
                    />
                    <div className="space-y-0.5">
                      <div className="text-xs font-bold text-slate-100">
                        Oszillation Fair-Share · Community
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Teile deinen persönlichen Link im Studio und sammle Fair-Share Punkte für Upgrades & Updates.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowFairShareModal(true)}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 text-xs font-bold inline-flex items-center gap-2 transition-colors shrink-0"
                  >
                    <img
                      src="/fairshare-siegel.jpg"
                      alt=""
                      className="w-[18px] h-[18px] rounded-full object-cover"
                    />
                    <span>Fair-Share Punkte & Community</span>
                  </button>
                </div>
              </div>
            )}

            {/* PANE: AUDIO & METROLOGY */}
            {activeTab === 'audio' && (
              <div className="space-y-5 animate-fade-in">
                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    EBU R128 Lautheitsziel (Integrated LUFS)
                  </h4>
                  <div className="grid grid-cols-4 gap-2">
                    {[-9, -12, -14, -16].map((lufs) => (
                      <button
                        key={lufs}
                        type="button"
                        onClick={() => setLufsTarget(lufs)}
                        className={`p-2.5 rounded-xl border text-center font-mono font-bold text-xs transition-all ${
                          lufsTarget === lufs
                            ? 'bg-blue-600 text-white border-blue-500 shadow'
                            : 'bg-slate-900/40 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {lufs} LUFS
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    -12 LUFS: Club/Electronic & Radio Master. -14 LUFS: Spotify/Tidal Standard. -16 LUFS: Apple Music.
                  </p>
                </div>

                <div className="space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">
                    Max True Peak Ceiling
                  </h4>
                  <div className="grid grid-cols-3 gap-2">
                    {[-1.0, -0.5, 0.0].map((tp) => (
                      <button
                        key={tp}
                        type="button"
                        onClick={() => setMaxTruePeakCeiling(tp)}
                        className={`p-2.5 rounded-xl border text-center font-mono font-bold text-xs transition-all ${
                          maxTruePeakCeiling === tp
                            ? 'bg-blue-600 text-white border-blue-500 shadow'
                            : 'bg-slate-900/40 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tp.toFixed(1)} dBTP
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* PANE: ABOUT */}
            {activeTab === 'about' && (
              <div className="space-y-4 animate-fade-in">
                <div className="flex items-center gap-3 p-4 rounded-xl bg-slate-900/40 border border-slate-800">
                  <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center text-blue-400 font-bold font-mono">
                    OMB
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-slate-100">Oszillation Mixing Buddy</h4>
                    <p className="text-xs text-slate-400">Local-First AI Co-Producer for DAWs (v0.9.5)</p>
                  </div>
                </div>

                <div className="space-y-2 text-xs text-slate-400 leading-relaxed">
                  <p>
                    Entwickelt von <strong>Oszillation Studio</strong> für professionelle Musikproduzenten und Toningenieure.
                  </p>
                  <p>
                    Verbindet High-Speed C++20/JUCE 8 Bit-Transparenz mit nativer macOS Accessibility Speicherübertragung und modernsten KI-Modellen (Gemini 3.5 Flash / DeepSeek Reasoner).
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 font-mono text-[11px] text-slate-400 space-y-1">
                  <div>Lizenz: PolyForm Noncommercial 1.0.0</div>
                  <div>Webseite: https://mixing.oszillation-studio.de</div>
                  <div>Host OS: macOS Apple Silicon (Mach-O ARM64)</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-800/80 bg-slate-900/60 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
          >
            Abbrechen
          </button>
          <button
            type="button"
            onClick={handleSaveAndApply}
            className="px-5 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-900/40 flex items-center gap-1.5 transition-all"
          >
            <Check className="w-4 h-4" />
            <span>Einstellungen übernehmen & speichern</span>
          </button>
        </div>
      </div>

      <FairShareModal
        isOpen={showFairShareModal}
        onClose={() => setShowFairShareModal(false)}
        currentEdition={licenseState?.tier || 'PRO'}
      />
    </div>
  );
};
