import { useRef, useState } from "react";
import { Maximize2, Minimize2, Volume2, VolumeX, X, ArrowRight, Trophy } from "lucide-react";
import type { ExecutedDrawResult } from "../types/luckyDraw";
import { SpinningWheelStage } from "./SpinningWheelStage";
import { RollingNamesStage } from "./RollingNamesStage";

interface Props {
  draw: ExecutedDrawResult;
  onClose: () => void;
}

export function DrawPresentationModal({ draw, onClose }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<"wheel" | "rolling">(draw.presentationMode || "wheel");
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [winnerStepIdx, setWinnerStepIdx] = useState(0);
  const [revealedRanks, setRevealedRanks] = useState<number[]>([]);

  const sortedWinners = [...draw.winners].sort((a, b) => a.rank - b.rank);
  const activeWinner = sortedWinners[winnerStepIdx] || sortedWinners[0];
  const isCurrentRevealed = activeWinner ? revealedRanks.includes(activeWinner.rank) : false;

  // Exclude previously revealed winners unless allow repeat was used (if backend picked distinct, filter them visually too)
  const revealedEntryIds = new Set(
    sortedWinners.filter((w) => revealedRanks.includes(w.rank) && w.rank !== activeWinner?.rank).map((w) => w.entryId)
  );
  const stageParticipants = draw.participants.filter((p) => !revealedEntryIds.has(p.entryId));

  const toggleFullscreen = async () => {
    if (!document.fullscreenElement && containerRef.current) {
      await containerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const handleRevealComplete = () => {
    if (activeWinner && !revealedRanks.includes(activeWinner.rank)) {
      setRevealedRanks((prev) => [...prev, activeWinner.rank]);
    }
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 flex flex-col bg-[#060B16] text-white overflow-y-auto"
    >
      {/* Top presentation bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 px-6 py-4">
        <div>
          <p className="text-xs font-medium text-amber-300">
            {draw.mode === "demo" ? "Free Demonstration Mode" : "Authorized Official Draw"} · {draw.financialSummary.totalEntries} Verified Entries · Net Pool {draw.financialSummary.netPrizePoolEtb.toLocaleString()} ETB
          </p>
          <h2 className="font-display text-xl font-bold text-white">{draw.eventTitle}</h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-700 bg-[#0D172B] p-1">
            <button
              onClick={() => setMode("wheel")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                mode === "wheel" ? "bg-amber-400 text-[#070D1A]" : "text-slate-300 hover:text-white"
              }`}
            >
              Spinning Wheel
            </button>
            <button
              onClick={() => setMode("rolling")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                mode === "rolling" ? "bg-amber-400 text-[#070D1A]" : "text-slate-300 hover:text-white"
              }`}
            >
              Rolling Names
            </button>
          </div>

          <button
            onClick={() => setMuted((m) => !m)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D172B] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-400/50 whitespace-nowrap"
          >
            {muted ? <VolumeX className="h-4 w-4 text-rose-400" /> : <Volume2 className="h-4 w-4 text-amber-300" />}
            {muted ? "Muted" : "Sound On"}
          </button>

          <button
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D172B] px-3 py-2 text-xs font-medium text-slate-200 hover:border-amber-400/50 whitespace-nowrap"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
          </button>

          <button
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0D172B] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <X className="h-4 w-4" />
            Close
          </button>
        </div>
      </div>

      {/* Center Stage */}
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center gap-8 px-6 py-8">
        {activeWinner && (
          <>
            <div className="text-center">
              <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
                Drawing Rank #{activeWinner.rank} of {sortedWinners.length}
              </p>
              <h3 className="mt-1 font-display text-2xl font-bold text-white">
                {activeWinner.prizeTitle}
                {activeWinner.awardedAmountEtb > 0
                  ? ` — ${activeWinner.awardedAmountEtb.toLocaleString()} ETB`
                  : ""}
              </h3>
            </div>

            {mode === "wheel" ? (
              <SpinningWheelStage
                participants={stageParticipants}
                targetWinner={activeWinner}
                muted={muted}
                isRevealed={isCurrentRevealed}
                onRevealComplete={handleRevealComplete}
              />
            ) : (
              <RollingNamesStage
                participants={stageParticipants}
                targetWinner={activeWinner}
                muted={muted}
                isRevealed={isCurrentRevealed}
                onRevealComplete={handleRevealComplete}
              />
            )}

            {isCurrentRevealed && winnerStepIdx < sortedWinners.length - 1 && (
              <button
                onClick={() => setWinnerStepIdx((i) => i + 1)}
                className="inline-flex items-center gap-2 rounded-xl border border-amber-400/60 bg-amber-400/15 px-6 py-3 text-sm font-bold text-amber-200 hover:bg-amber-400/25 whitespace-nowrap"
              >
                Proceed to Winner #{sortedWinners[winnerStepIdx + 1].rank}
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </>
        )}

        {/* Revealed Winners Board */}
        {revealedRanks.length > 0 && (
          <div className="w-full max-w-4xl border-t border-slate-800 pt-6">
            <h4 className="mb-4 flex items-center gap-2 font-display text-sm font-semibold text-amber-300">
              <Trophy className="h-4 w-4" />
              Official Winners Announced
            </h4>
            <div className="grid gap-4 sm:grid-cols-3">
              {sortedWinners
                .filter((w) => revealedRanks.includes(w.rank))
                .map((w) => (
                  <div
                    key={w.rank}
                    className="rounded-xl border border-slate-800 bg-[#0D172B] p-4"
                  >
                    <p className="text-xs font-semibold text-amber-300">
                      #{w.rank} · {w.prizeType}
                    </p>
                    <p className="mt-1 font-display text-lg font-bold text-white">
                      {w.participantName}
                    </p>
                    <p className="mt-1 font-mono text-xs text-slate-400">
                      {w.entryCode} · {w.prizeTitle}
                    </p>
                    {w.awardedAmountEtb > 0 && (
                      <p className="mt-2 font-mono text-sm font-bold text-emerald-400">
                        {w.awardedAmountEtb.toLocaleString()} ETB
                      </p>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      {/* Verification hash footer */}
      <div className="border-t border-slate-800/80 px-6 py-3 text-center font-mono text-xs text-slate-500">
        Backend CSPRNG Verification Hash: {draw.csprngCommitHash}
      </div>
    </div>
  );
}
