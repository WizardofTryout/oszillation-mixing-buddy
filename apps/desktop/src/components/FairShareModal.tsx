import React, { useState, useEffect } from 'react';
import { X, Copy, Check, RefreshCw, ExternalLink, AlertTriangle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';

interface FairShareTierCounts {
  tier1: number;
  tier2: number;
  tier3: number;
}

interface FairShareStatus {
  share_id: string;
  share_link: string;
  installer_filename: string;
  available_points: number;
  pending_points: number;
  tier_counts: FairShareTierCounts;
  initial_referrer_share_id: string | null;
  online_synced: boolean;
  edition: string;
}

interface FairShareRedeemResult {
  success: boolean;
  message: string;
  remaining_points: number | null;
}

interface FairShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentEdition?: string;
}

const STUDIO_UPGRADE_POINTS = 1500;
const UPDATE_PLAN_POINTS = 490;

export const FairShareModal: React.FC<FairShareModalProps> = ({
  isOpen,
  onClose,
  currentEdition = 'PRO',
}) => {
  const [status, setStatus] = useState<FairShareStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [redeeming, setRedeeming] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadStatus = async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const data = await invoke<FairShareStatus>('get_fairshare_status', {
        edition: currentEdition,
      });
      setStatus(data);
    } catch {
      setStatus({
        share_id: 'LOCAL',
        share_link: 'https://mixing.oszillation-studio.de/get/LOCAL',
        installer_filename: 'Oszillation-Mixing-Buddy-[SHARE-LOCAL].dmg',
        available_points: 0,
        pending_points: 0,
        tier_counts: { tier1: 0, tier2: 0, tier3: 0 },
        initial_referrer_share_id: null,
        online_synced: false,
        edition: currentEdition,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadStatus();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const availablePoints = status?.available_points ?? 0;
  const pendingPoints = status?.pending_points ?? 0;
  const t1 = status?.tier_counts.tier1 ?? 0;
  const t2 = status?.tier_counts.tier2 ?? 0;
  const t3 = status?.tier_counts.tier3 ?? 0;

  const isStudioPostActive = currentEdition.toUpperCase().includes('STUDIO');
  const studioMissing = Math.max(0, STUDIO_UPGRADE_POINTS - availablePoints);
  const studioProgressPct = Math.min(100, Math.round((availablePoints / STUDIO_UPGRADE_POINTS) * 100));

  const updateMissing = Math.max(0, UPDATE_PLAN_POINTS - availablePoints);
  const updateProgressPct = Math.min(100, Math.round((availablePoints / UPDATE_PLAN_POINTS) * 100));

  const handleCopyLink = async () => {
    if (!status?.share_link) return;
    try {
      await navigator.clipboard.writeText(status.share_link);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    } catch {
      setFeedback({ type: 'error', message: 'Zwischenablage konnte nicht beschrieben werden.' });
    }
  };

  const handleRedeem = async (rewardType: 'studio_upgrade' | 'update_plan_12m') => {
    setRedeeming(rewardType);
    setFeedback(null);
    try {
      const res = await invoke<FairShareRedeemResult>('redeem_fairshare_points', {
        rewardType,
      });
      setFeedback({
        type: res.success ? 'success' : 'error',
        message: res.message,
      });
      if (res.success) {
        await loadStatus();
      }
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: typeof err === 'string' ? err : 'Einlösung derzeit nicht möglich.',
      });
    } finally {
      setRedeeming(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-950 border border-slate-800 shadow-2xl text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Fair-Share Seal (48x48) */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-slate-800/80 bg-slate-900/50">
          <div className="flex items-center gap-4">
            <img
              src="/fairshare-siegel.jpg"
              alt="Oszillation Fair-Share Siegel"
              className="w-12 h-12 rounded-full border border-emerald-500/40 shadow-md object-cover shrink-0"
            />
            <div>
              <span className="text-[10px] font-mono font-bold tracking-widest uppercase text-emerald-400 block">
                VON MUSIKERN FÜR MUSIKER · OSZILLATION FAIR-SHARE
              </span>
              <h3 className="text-base sm:text-lg font-bold text-slate-100 leading-snug">
                Teile gute Werkzeuge im Studio und sammle Fair-Share Punkte
              </h3>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Explanation Box */}
          <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-300 leading-relaxed">
            Wenn dir Oszillation Mixing Buddy im Alltag hilft, darfst du deinen persönlichen Link
            oder deine persönliche Installer-Datei ganz offiziell an befreundete Musiker und
            Tonstudios weitergeben. Erwirbt ein Kollege über deinen Tipp eine Lizenz, bedanken wir
            uns mit 15 % als Fair-Share Punkte (sowie 10 % in Runde 2 und 5 % in Runde 3). Deine
            Punkte kannst du direkt für Upgrades und Update-Plan-Verlängerungen einlösen.
          </div>

          {/* Personal Share Link & Installer Info */}
          <div className="p-4 rounded-xl bg-slate-900/40 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Deine persönliche Share-ID:{' '}
                <strong className="text-cyan-300">{status?.share_id || '...'}</strong>
              </span>
              <button
                type="button"
                onClick={loadStatus}
                disabled={loading}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-cyan-300 transition-colors"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>{status?.online_synced ? 'Online synchronisiert' : 'Offline-Modus'}</span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                readOnly
                value={status?.share_link || ''}
                className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs font-mono text-slate-200 select-all"
              />
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>
                  {copiedLink ? 'Link kopiert' : 'Persönlichen Fair-Share-Link kopieren'}
                </span>
              </button>
            </div>

            <div className="text-[11px] text-slate-400 font-mono">
              Persönliche Weitergabe-Datei: <span className="text-slate-200">{status?.installer_filename}</span>
            </div>
            {status?.initial_referrer_share_id && (
              <div className="text-[11px] text-emerald-400 font-mono">
                Erkannter Empfehler bei Erstinstallation: {status.initial_referrer_share_id}
              </div>
            )}
          </div>

          {/* 3 Status Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-900/60 border border-emerald-500/30 space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
                Verfügbare Punkte
              </span>
              <span className="text-xl font-bold text-emerald-400 block font-mono">
                {availablePoints} Punkte
              </span>
              <span className="text-[11px] text-slate-400 block">
                Bereit zur Einlösung für Upgrades & Updates
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
                Vorgemerkte Punkte (14-Tage-Prüfung)
              </span>
              <span className="text-xl font-bold text-amber-300 block font-mono">
                {pendingPoints} Punkte
              </span>
              <span className="text-[11px] text-slate-400 block">
                Wird nach Ablauf der Rückgabefrist automatisch frei
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block">
                Empfohlene Studios (Runde 1 / 2 / 3)
              </span>
              <span className="text-xl font-bold text-cyan-300 block font-mono">
                {t1} / {t2} / {t3}
              </span>
              <span className="text-[11px] text-slate-400 block">
                15 % / 10 % / 5 % Gemeinschafts-Fluss
              </span>
            </div>
          </div>

          {/* Feedback Banner */}
          {feedback && (
            <div
              className={`p-3 rounded-xl text-xs flex items-center gap-2 border ${
                feedback.type === 'success'
                  ? 'bg-emerald-950/40 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-950/40 text-amber-200 border-amber-500/30'
              }`}
            >
              {feedback.type === 'success' ? (
                <Check className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
          )}

          {/* Redeem Targets (Zero Cash-Drain: Points only for Upgrades & Update Plan) */}
          <div className="space-y-3">
            {/* Target 1: Studio / Post Upgrade */}
            <div className="p-4 rounded-xl bg-slate-900/50 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-100">
                  Fortschritt zum Studio / Post Upgrade: {availablePoints} von {STUDIO_UPGRADE_POINTS} Punkten
                </span>
                <span className="font-mono text-cyan-300">{studioProgressPct} %</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-cyan-500 to-emerald-400 transition-all duration-300"
                  style={{ width: `${studioProgressPct}%` }}
                />
              </div>

              {isStudioPostActive ? (
                <div className="text-xs font-semibold text-emerald-400 pt-1">
                  ✓ Studio / Post Edition ist auf diesem System bereits aktiv
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={studioMissing > 0 || redeeming !== null}
                    onClick={() => handleRedeem('studio_upgrade')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                      studioMissing === 0
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                        : 'bg-slate-800 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    {redeeming === 'studio_upgrade'
                      ? 'Wird eingelöst...'
                      : studioMissing === 0
                      ? `Jetzt ${STUDIO_UPGRADE_POINTS} Punkte für Studio / Post Upgrade einlösen`
                      : `Upgrade mit Punkten freischalten (Noch ${studioMissing} Punkte benötigt)`}
                  </button>
                  <a
                    href="https://mixing.oszillation-studio.de/#pricing"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 underline underline-offset-2"
                  >
                    <span>Oder Upgrade regulär im Shop ansehen</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>

            {/* Target 2: +12 Months Update Plan */}
            <div className="p-4 rounded-xl bg-slate-900/50 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-100">
                  +12 Monate Update-Plan: {availablePoints} von {UPDATE_PLAN_POINTS} Punkten
                </span>
                <span className="font-mono text-cyan-300">{updateProgressPct} %</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-300"
                  style={{ width: `${updateProgressPct}%` }}
                />
              </div>
              <button
                type="button"
                disabled={updateMissing > 0 || redeeming !== null}
                onClick={() => handleRedeem('update_plan_12m')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                  updateMissing === 0
                    ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                    : 'bg-slate-800 text-slate-400 cursor-not-allowed'
                }`}
              >
                {redeeming === 'update_plan_12m'
                  ? 'Wird eingelöst...'
                  : updateMissing === 0
                  ? `Jetzt ${UPDATE_PLAN_POINTS} Punkte für +12 Monate Updates einlösen`
                  : `+12 Monate Update-Plan einlösen (Noch ${updateMissing} Punkte benötigt)`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
