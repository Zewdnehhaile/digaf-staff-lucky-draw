import { useEffect, useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import { Play, Trophy } from "lucide-react";
import type { DrawParticipant, DrawWinner } from "../types/luckyDraw";
import { playTickSound, playWinFanfare } from "../utils/audio";

interface Props {
  participants: DrawParticipant[];
  targetWinner: DrawWinner;
  muted: boolean;
  isRevealed: boolean;
  onRevealComplete: () => void;
}

const ITEM_HEIGHT = 72;

export function RollingNamesStage({
  participants,
  targetWinner,
  muted,
  isRevealed,
  onRevealComplete,
}: Props) {
  const [rolling, setRolling] = useState(false);
  const [offsetPx, setOffsetPx] = useState(0);
  const frameRef = useRef<number>(0);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const { reelItems, targetIndex } = useMemo(() => {
    const base = participants.length > 0 ? participants : [{ entryId: "0", entryCode: "---", participantName: targetWinner.participantName }];
    const list: DrawParticipant[] = [];
    // Build enough rows so the reel scrolls cleanly across ~60+ entries
    const minTotal = Math.max(54, base.length * 4);
    while (list.length < minTotal) {
      list.push(...base);
    }
    const finalIdx = list.length - Math.max(4, Math.floor(base.length / 2));
    list[finalIdx] = {
      entryId: targetWinner.entryId,
      entryCode: targetWinner.entryCode,
      participantName: targetWinner.participantName,
    };
    return { reelItems: list, targetIndex: finalIdx };
  }, [participants, targetWinner]);

  useEffect(() => {
    setOffsetPx(0);
    return () => cancelAnimationFrame(frameRef.current);
  }, [targetWinner.entryId]);

  const handleStartRoll = () => {
    if (rolling) return;
    const centerSlotOffset = 2 * ITEM_HEIGHT;
    const targetTranslate = targetIndex * ITEM_HEIGHT - centerSlotOffset;
    const durationMs = 5500;
    const startTime = performance.now();
    let lastIndexCrossed = -1;

    setRolling(true);

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 4);
      const currentY = targetTranslate * eased;
      setOffsetPx(currentY);

      const crossed = Math.floor((currentY + centerSlotOffset) / ITEM_HEIGHT);
      if (crossed !== lastIndexCrossed) {
        lastIndexCrossed = crossed;
        playTickSound(mutedRef.current, 540 + (1 - t) * 260);
      }

      if (t < 1) {
        frameRef.current = requestAnimationFrame(tick);
      } else {
        setRolling(false);
        playWinFanfare(mutedRef.current);
        void confetti({
          particleCount: 110,
          spread: 75,
          origin: { y: 0.58 },
          colors: ["#F5C451", "#FFFFFF", "#D4AF37", "#1E3A8A"],
        });
        onRevealComplete();
      }
    };

    frameRef.current = requestAnimationFrame(tick);
  };

  return (
    <div className="flex w-full max-w-2xl flex-col items-center gap-6">
      <div className="relative h-[360px] w-full overflow-hidden rounded-2xl border border-amber-400/35 bg-[#091224]">
        {/* Top & bottom gradient scrims */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-[#091224] via-[#091224]/80 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-28 bg-gradient-to-t from-[#091224] via-[#091224]/80 to-transparent" />

        {/* Center gold selection window */}
        <div
          className="pointer-events-none absolute inset-x-4 z-10 rounded-xl border-2 border-amber-400 bg-amber-400/10"
          style={{ top: `${2 * ITEM_HEIGHT}px`, height: `${ITEM_HEIGHT}px` }}
        />

        <div
          className="will-change-transform"
          style={{ transform: `translate3d(0, -${offsetPx}px, 0)` }}
        >
          {reelItems.map((item, idx) => (
            <div
              key={`${item.entryId}-${idx}`}
              className="flex items-center justify-between px-8"
              style={{ height: `${ITEM_HEIGHT}px` }}
            >
              <span className="font-display text-xl font-bold text-white truncate">
                {item.participantName}
              </span>
              <span className="font-mono text-sm text-amber-300 shrink-0 ml-4">
                {item.entryCode}
              </span>
            </div>
          ))}
        </div>
      </div>

      {!isRevealed ? (
        <button
          onClick={handleStartRoll}
          disabled={rolling}
          className="inline-flex items-center gap-2.5 rounded-xl bg-amber-400 px-7 py-3.5 text-base font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-60 whitespace-nowrap"
        >
          <Play className="h-5 w-5" />
          {rolling
            ? `Rolling Names for Winner #${targetWinner.rank}...`
            : `Start Rolling for Winner #${targetWinner.rank}`}
        </button>
      ) : (
        <div className="w-full rounded-2xl border border-amber-400/50 bg-[#0F1B35] p-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-400/15 text-amber-300">
            <Trophy className="h-6 w-6" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
            Winner #{targetWinner.rank} · {targetWinner.prizeType}
          </p>
          <h3 className="mt-1 font-display text-3xl font-extrabold text-white">
            {targetWinner.participantName}
          </h3>
          <p className="mt-2 font-mono text-sm text-slate-300">
            Ticket {targetWinner.entryCode} · {targetWinner.prizeTitle}
            {targetWinner.awardedAmountEtb > 0
              ? ` · ${targetWinner.awardedAmountEtb.toLocaleString()} ETB`
              : ""}
          </p>
        </div>
      )}
    </div>
  );
}
