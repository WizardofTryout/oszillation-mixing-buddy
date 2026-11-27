import React, { useState, useEffect } from 'react';
import type { MixActionProposal } from '@mixing-buddy/shared-types';
import {
  Check,
  X,
  Volume2,
  VolumeX,
  Sparkles,
  Pin,
  RotateCcw,
  RotateCw,
  Loader2,
  ChevronDown,
  ChevronUp,
  FileText,
  Clock
} from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

function formatCardDate(ts?: number): string {
  if (!ts) return '';
  const date = new Date(ts);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isToday) {
    return timeStr;
  }
  return `${date.getDate()}.${date.getMonth() + 1}. ${timeStr}`;
}

interface ActionCardProps {
  proposal: MixActionProposal;
  defaultExpanded?: boolean;
  forceExpanded?: boolean | null;
  expandTrigger?: number;
  onApply: (id: string, selectedIndices?: number[], includeSidechain?: boolean) => Promise<void> | void;
  onReject: (id: string) => void;
  onAudition: (id: string) => Promise<void> | void;
  onUndoCard?: (id: string) => Promise<void> | void;
  onTogglePin?: (id: string) => void;
  onRollbackDelta?: (proposalId: string, deltaIndex: number) => Promise<void> | void;
  onRedoDelta?: (proposalId: string, deltaIndex: number) => Promise<void> | void;
  onRollbackSidechain?: (proposalId: string) => Promise<void> | void;
  onRedoSidechain?: (proposalId: string) => Promise<void> | void;
  onUpdateNote?: (proposalId: string, note: string) => void;
  onToggleLockOpen?: (proposalId: string) => void;
}

export const ActionCard: React.FC<ActionCardProps> = ({
  proposal,
  defaultExpanded = false,
  forceExpanded = null,
  expandTrigger,
  onApply,
  onReject,
  onAudition,
  onUndoCard,
  onTogglePin,
  onRollbackDelta,
  onRedoDelta,
  onRollbackSidechain,
  onRedoSidechain,
  onUpdateNote,
  onToggleLockOpen
}) => {
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(() =>
    new Set(proposal.deltas.map((_, i) => i))
  );
  const [rolledBackIndices, setRolledBackIndices] = useState<Set<number>>(new Set());
  const [sidechainSelected, setSidechainSelected] = useState<boolean>(true);
  const [sidechainRolledBack, setSidechainRolledBack] = useState<boolean>(false);
  const [executingAction, setExecutingAction] = useState<'apply' | 'undo' | 'audition' | null>(null);

  // Klapp- und Notiz-Zustand
  const [isExpanded, setIsExpanded] = useState<boolean>(() =>
    Boolean(proposal.isLockedOpen ?? defaultExpanded)
  );
  const [noteOpen, setNoteOpen] = useState<boolean>(() => Boolean(proposal.userNote));
  const [noteText, setNoteText] = useState<string>(proposal.userNote || '');
  const [rationaleOpen, setRationaleOpen] = useState<boolean>(false);

  useEffect(() => {
    if (forceExpanded !== null && forceExpanded !== undefined) {
      setIsExpanded(forceExpanded);
    }
  }, [forceExpanded]);

  useEffect(() => {
    if (proposal.isLockedOpen) {
      setIsExpanded(true);
    }
  }, [proposal.isLockedOpen]);

  useEffect(() => {
    if (expandTrigger) {
      setIsExpanded(true);
    }
  }, [expandTrigger]);

  useEffect(() => {
    setNoteText(proposal.userNote || '');
  }, [proposal.userNote]);

  const isApplied = proposal.status === 'applied';
  const isAuditioning = proposal.status === 'auditioning';

  const handleApplyClick = async () => {
    if (executingAction) return;
    setExecutingAction('apply');
    try {
      await onApply(proposal.id, Array.from(selectedIndices), sidechainSelected);
      if (!sidechainSelected) {
        setSidechainRolledBack(true);
      }
    } finally {
      setExecutingAction(null);
    }
  };

  const handleUndoClick = async () => {
    if (executingAction || !onUndoCard) return;
    setExecutingAction('undo');
    try {
      await onUndoCard(proposal.id);
    } finally {
      setExecutingAction(null);
    }
  };

  const handleAuditionClick = async () => {
    if (executingAction) return;
    setExecutingAction('audition');
    try {
      await onAudition(proposal.id);
    } finally {
      setExecutingAction(null);
    }
  };

  const toggleIndex = (idx: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        next.delete(idx);
      } else {
        next.add(idx);
      }
      return next;
    });
  };

  const handleSaveNote = () => {
    if (onUpdateNote) {
      onUpdateNote(proposal.id, noteText);
    }
  };

  return (
    <div
      id={`card_${proposal.id}`}
      className={`bg-darkSurface rounded-lg p-3.5 shadow-xl flex flex-col gap-2.5 transition-all scroll-mt-24 ${
        proposal.isPinned
          ? 'border-2 border-amber-500/60 shadow-amber-950/20'
          : 'border border-blue-500/40'
      }`}
    >
      {/* Header – Klickbar zum Aus-/Einklappen */}
      <div
        onClick={() => setIsExpanded((prev) => !prev)}
        className="flex flex-col gap-1.5 cursor-pointer select-none hover:bg-slate-800/30 p-1.5 rounded transition-colors"
      >
        {/* Zeile 1: Titel links + Status & Primär-Aktionen rechts */}
        <div className="flex items-center justify-between gap-2 min-w-0 w-full">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="p-1 rounded-md bg-blue-500/10 text-blue-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </span>
            <h4 className="text-sm font-bold text-slate-100 truncate min-w-0 flex-1" title={proposal.title}>
              {proposal.title}
            </h4>
            {/* Notiz-Badge wenn Notiz existiert */}
            {proposal.userNote && (
              <span
                className="text-[10px] font-sans font-medium px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center gap-1 shrink-0"
                title={`Notiz: ${proposal.userNote}`}
              >
                <FileText className="w-2.5 h-2.5" />
                <span className="hidden sm:inline">Notiz</span>
              </span>
            )}
          </div>

          {/* Rechte Aktionen Zeile 1 */}
          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            {proposal.isPinned && (
              <span className="text-[10px] uppercase font-bold font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center gap-1 shrink-0">
                <span>📌</span>
                <span className="hidden sm:inline">Gespeichert</span>
              </span>
            )}
            <span
              className={`text-[10px] uppercase font-mono px-2 py-0.5 rounded shrink-0 ${
                isApplied ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/30' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {proposal.status}
            </span>

            {onTogglePin && (
              <button
                type="button"
                onClick={() => onTogglePin(proposal.id)}
                className={`p-1 rounded transition-colors shrink-0 ${
                  proposal.isPinned
                    ? 'text-amber-400 hover:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20'
                    : 'text-slate-500 hover:text-slate-200 hover:bg-slate-800/80'
                }`}
                title={proposal.isPinned ? 'Vom Merkzettel lösen' : 'Karte dauerhaft anpinnen'}
              >
                <Pin className={`w-3.5 h-3.5 ${proposal.isPinned ? 'fill-amber-400' : ''}`} />
              </button>
            )}

            <button
              type="button"
              onClick={() => onReject(proposal.id)}
              className="p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-slate-800/80 transition-colors shrink-0"
              title="Karte verwerfen & entfernen"
            >
              <X className="w-3.5 h-3.5" />
            </button>

            {/* Chevron Toggle */}
            <button
              type="button"
              onClick={() => setIsExpanded((prev) => !prev)}
              className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors shrink-0"
              title={isExpanded ? 'Karte einklappen' : 'Karte ausklappen'}
            >
              {isExpanded ? <ChevronUp className="w-4 h-4 text-blue-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
            </button>
          </div>
        </div>

        {/* Zeile 2: Subtitle Metadaten links + "Offen halten" rechts */}
        <div className="flex items-center justify-between gap-2 min-w-0 w-full pl-7">
          {/* Metadaten Strip: NIEMALS Zeilenumbrüche pro Wort! Sauber mit ellipsis und nowrap */}
          <div className="flex items-center gap-1.5 text-[11px] text-blue-400/90 uppercase tracking-wide min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
            <span className="font-semibold shrink-0">{proposal.category.replace('_', ' ')}</span>
            <span className="text-slate-600 shrink-0">•</span>
            <span className="shrink-0">{(proposal.confidenceScore * 100).toFixed(0)}% Conf.</span>
            {proposal.timestamp && (
              <>
                <span className="text-slate-600 shrink-0">•</span>
                <span
                  className="text-slate-400 font-mono text-[10px] lowercase flex items-center gap-0.5 shrink-0"
                  title={new Date(proposal.timestamp).toLocaleString()}
                >
                  <Clock className="w-2.5 h-2.5" />
                  {formatCardDate(proposal.timestamp)}
                </span>
              </>
            )}
            {!isExpanded && (
              <>
                <span className="text-slate-600 shrink-0">•</span>
                <span className="text-slate-400 lowercase font-mono shrink-0">
                  {proposal.deltas.length} mod{proposal.deltas.length === 1 ? '' : 's'}
                  {proposal.sidechainRoute ? ' + sidechain' : ''}
                </span>
              </>
            )}
          </div>

          {/* Haken: Offen halten – sauber rechts platziert */}
          {onToggleLockOpen && (
            <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
              <label
                className="flex items-center gap-1 text-[10px] font-sans text-slate-400 hover:text-slate-200 cursor-pointer select-none bg-slate-800/80 hover:bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700/60 transition-colors"
                title="Karte dauerhaft offen halten (wird beim Auto-Kollabieren nicht eingeklappt)"
              >
                <input
                  type="checkbox"
                  checked={Boolean(proposal.isLockedOpen)}
                  onChange={() => onToggleLockOpen(proposal.id)}
                  className="w-3 h-3 rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-0 cursor-pointer accent-blue-500"
                />
                <span className="whitespace-nowrap">Offen halten</span>
              </label>
            </div>
          )}
        </div>
      </div>

      {/* Ausgeklappter Inhalt */}
      {isExpanded && (
        <div className="flex flex-col gap-3 pt-1 border-t border-slate-800/60">
          {/* Rationale – collapsible accordion with markdown rendering */}
          {(() => {
            const fullContent = proposal.description
              ? `**${proposal.rationale}**\n\n${proposal.description}`
              : proposal.rationale;
            const shortRationale =
              proposal.rationale.length > 120
                ? proposal.rationale.slice(0, 120) + '…'
                : proposal.rationale;

            return (
              <div className="rounded border border-darkBorder/40 bg-slate-900/40 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setRationaleOpen((o) => !o)}
                  className="w-full flex items-start justify-between gap-2 px-2.5 py-2 text-left hover:bg-slate-800/40 transition-colors"
                >
                  <div className="text-xs text-slate-300 leading-relaxed space-y-1 flex-1">
                    <MarkdownRenderer content={rationaleOpen ? fullContent : shortRationale} />
                  </div>
                  <span className="text-slate-500 text-[10px] mt-0.5 shrink-0 select-none">
                    {rationaleOpen ? '▲' : '▼'}
                  </span>
                </button>
              </div>
            );
          })()}

          {/* Notizfeld – Individuelle Notiz / Entscheidung */}
          <div className="rounded border border-slate-700/40 bg-slate-900/30 overflow-hidden">
            <button
              type="button"
              onClick={() => setNoteOpen((o) => !o)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-left hover:bg-slate-800/40 transition-colors text-xs text-slate-300"
            >
              <div className="flex items-center gap-1.5 font-sans">
                <FileText className="w-3.5 h-3.5 text-amber-400" />
                <span className="font-semibold text-slate-200 text-[11px]">
                  Eigene Mix-Notiz {proposal.userNote ? '(Vorhanden)' : '(Optional)'}
                </span>
              </div>
              <span className="text-slate-500 text-[10px] select-none">
                {noteOpen ? '▲' : '▼'}
              </span>
            </button>
            {noteOpen && (
              <div className="p-2.5 pt-1 border-t border-slate-800/40 space-y-2">
                <textarea
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  onBlur={handleSaveNote}
                  placeholder="Notizen oder Begründung für Mix-Entscheidungen festhalten..."
                  rows={2}
                  className="w-full text-xs bg-slate-950/80 border border-slate-700/60 rounded p-2 text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500/80 font-sans resize-y"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveNote}
                    className="text-[10px] text-blue-400 hover:text-blue-300 font-sans px-2.5 py-1 rounded bg-blue-950/40 hover:bg-blue-900/50 border border-blue-500/30 transition-colors font-medium shadow-sm"
                  >
                    Notiz speichern
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Sidechain Routing Header Strip */}
          {proposal.sidechainRoute && (
            <div
              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs px-2.5 py-1.5 rounded font-mono transition-colors border ${
                sidechainRolledBack
                  ? 'bg-amber-950/20 border-amber-500/30 opacity-75'
                  : !isApplied && !sidechainSelected
                  ? 'bg-indigo-950/20 border-indigo-500/20 opacity-50'
                  : 'bg-indigo-950/50 border-indigo-500/40'
              }`}
            >
              <div className="flex items-center gap-2 text-indigo-300 min-w-0 flex-wrap">
                {/* Vor dem Anwenden: Checkbox */}
                {!isApplied && (
                  <input
                    type="checkbox"
                    checked={sidechainSelected}
                    onChange={() => setSidechainSelected((prev) => !prev)}
                    className="w-3.5 h-3.5 rounded border-indigo-700 bg-slate-900 text-indigo-500 focus:ring-0 cursor-pointer accent-indigo-500 shrink-0"
                    title={sidechainSelected ? 'Sidechain ausschließen' : 'Sidechain zum Anwenden auswählen'}
                  />
                )}
                <span className="font-semibold text-indigo-200 shrink-0">🔗 Sidechain:</span>
                <span className={`truncate ${sidechainRolledBack ? 'line-through text-amber-300/70' : ''}`}>
                  {proposal.sidechainRoute.trackName} (Slot {proposal.sidechainRoute.slotIndex})
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                <div className={`font-bold ${sidechainRolledBack ? 'text-amber-400 line-through' : 'text-indigo-400'}`}>
                  ← {proposal.sidechainRoute.sourcePath}
                </div>

                {/* Nach dem Anwenden: Granularer Rollback-Button (Undo) oder Wiederherstellen (Redo) */}
                {isApplied && (
                  sidechainRolledBack ? (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (onRedoSidechain) {
                          await onRedoSidechain(proposal.id);
                        }
                        setSidechainRolledBack(false);
                      }}
                      className="flex items-center gap-1 text-[10px] text-emerald-300 hover:text-emerald-200 font-sans px-2 py-0.5 rounded bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-500/40 ml-1 transition-colors shadow-sm"
                      title="Diesen Sidechain erneut in der DAW verdrahten (Redo)"
                    >
                      <RotateCw className="w-3 h-3" />
                      <span>Wiederherstellen</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (onRollbackSidechain) {
                          await onRollbackSidechain(proposal.id);
                        }
                        setSidechainRolledBack(true);
                      }}
                      className="flex items-center gap-1 text-[10px] text-amber-300 hover:text-amber-200 font-sans px-2 py-0.5 rounded bg-amber-950/50 hover:bg-amber-900/60 border border-amber-500/30 ml-1 transition-colors"
                      title="Diesen Sidechain in der DAW trennen (Undo)"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Rückgängig</span>
                    </button>
                  )
                )}
              </div>
            </div>
          )}

          {/* Parameter Deltas Diff */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
              Proposed Modifications:
            </span>
            <div className="space-y-1">
              {proposal.deltas.map((delta, idx) => {
                const isRolledBack = rolledBackIndices.has(idx);
                const isChecked = selectedIndices.has(idx);

                return (
                  <div
                    key={idx}
                    className={`flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs px-2.5 py-1.5 rounded border font-mono transition-colors ${
                      isRolledBack
                        ? 'bg-amber-950/20 border-amber-500/30 opacity-75'
                        : !isApplied && !isChecked
                        ? 'bg-slate-900/30 border-darkBorder/20 opacity-50'
                        : 'bg-slate-900/60 border-darkBorder/40'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-slate-200 min-w-0 flex-wrap">
                      {/* Vor dem Anwenden: Checkbox */}
                      {!isApplied && (
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleIndex(idx)}
                          className="w-3.5 h-3.5 rounded border-slate-700 bg-slate-900 text-blue-500 focus:ring-0 cursor-pointer accent-blue-500 shrink-0"
                          title={isChecked ? 'Auswahl aufheben' : 'Zum Anwenden auswählen'}
                        />
                      )}
                      <span className="font-semibold text-blue-300">{delta.trackName}</span>
                      {delta.pluginName && <span className="text-slate-500">› {delta.pluginName}</span>}
                      <span className="text-slate-400">› {delta.parameterName}</span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                      <span className="text-slate-500 line-through">
                        {delta.currentValue.toFixed(1)} {delta.unit}
                      </span>
                      <span className="text-slate-400">→</span>
                      <span
                        className={`font-bold ${
                          isRolledBack ? 'text-amber-400 line-through' : 'text-emerald-400'
                        }`}
                      >
                        {delta.proposedValue.toFixed(1)} {delta.unit}
                      </span>

                      {/* Nach dem Anwenden: Granularer Rollback-Button (Undo) oder Wiederherstellen (Redo) */}
                      {isApplied && (
                        isRolledBack ? (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (onRedoDelta) {
                                await onRedoDelta(proposal.id, idx);
                              }
                              setRolledBackIndices((prev) => {
                                const next = new Set(prev);
                                next.delete(idx);
                                return next;
                              });
                            }}
                            className="flex items-center gap-1 text-[10px] text-emerald-300 hover:text-emerald-200 font-sans px-2 py-0.5 rounded bg-emerald-950/60 hover:bg-emerald-900/70 border border-emerald-500/40 ml-1 transition-colors shadow-sm"
                            title="Diesen Wert erneut in der DAW anwenden (Redo)"
                          >
                            <RotateCw className="w-3 h-3" />
                            <span>Wiederherstellen</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (onRollbackDelta) {
                                await onRollbackDelta(proposal.id, idx);
                              }
                              setRolledBackIndices((prev) => new Set(prev).add(idx));
                            }}
                            className="flex items-center gap-1 text-[10px] text-amber-300 hover:text-amber-200 font-sans px-2 py-0.5 rounded bg-amber-950/50 hover:bg-amber-900/60 border border-amber-500/30 ml-1 transition-colors"
                            title="Nur diesen Parameter in der DAW zurücksetzen (Undo)"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Rückgängig</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex justify-end items-center gap-2 pt-2 border-t border-darkBorder/40">
            <button
              type="button"
              onClick={handleAuditionClick}
              disabled={executingAction !== null}
              className={`px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 transition-all ${
                executingAction === 'audition'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50 animate-pulse cursor-wait'
                  : isAuditioning
                  ? 'bg-amber-500/25 text-amber-300 border border-amber-500/60 shadow-lg shadow-amber-950/40 animate-pulse'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
              }`}
              title={isAuditioning ? 'A/B-Vorhören beenden und auf Originalzustand zurücksetzen' : 'A/B Vergleich mit DAW-Playback starten'}
            >
              {executingAction === 'audition' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                  <span>A/B Umschalten...</span>
                </>
              ) : isAuditioning ? (
                <>
                  <VolumeX className="w-3.5 h-3.5 text-amber-300" />
                  <span>A/B Beenden</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                  <span>A/B Listen</span>
                </>
              )}
            </button>

            {!isApplied && (
              <button
                type="button"
                onClick={() => onReject(proposal.id)}
                disabled={executingAction !== null}
                className="px-3 py-1.5 rounded text-xs font-semibold bg-red-950/40 hover:bg-red-900/50 text-red-300 flex items-center gap-1.5 transition-colors border border-red-800/40 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <X className="w-3.5 h-3.5" />
                <span>Verwerfen</span>
              </button>
            )}

            {isApplied ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleUndoClick}
                  disabled={executingAction !== null}
                  className={`px-3.5 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-md ${
                    executingAction === 'undo'
                      ? 'bg-amber-950/70 text-amber-200 border border-amber-500/60 cursor-wait'
                      : 'bg-amber-950/50 hover:bg-amber-900/70 text-amber-300 border border-amber-500/50'
                  }`}
                  title="Alle angewendeten Änderungen dieser Karte in der DAW rückgängig machen (Undo)"
                >
                  {executingAction === 'undo' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                      <span>Rückgängig...</span>
                    </>
                  ) : (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Rückgängig (Undo)</span>
                    </>
                  )}
                </button>
                <span className="px-3 py-1.5 rounded text-xs font-semibold bg-emerald-950/60 text-emerald-400 border border-emerald-500/40 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  Angewendet
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleApplyClick}
                disabled={selectedIndices.size === 0 || executingAction !== null}
                className={`px-3.5 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-md ${
                  executingAction === 'apply'
                    ? 'bg-blue-600/80 text-white cursor-wait animate-pulse shadow-lg shadow-blue-500/20'
                    : selectedIndices.size === 0 || executingAction !== null
                    ? 'opacity-40 cursor-not-allowed bg-slate-800 text-slate-400'
                    : 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-900/30'
                }`}
              >
                {executingAction === 'apply' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                    <span>Wird angewendet...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Anwenden</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
