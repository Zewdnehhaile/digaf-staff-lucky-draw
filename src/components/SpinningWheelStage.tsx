import { useEffect, useRef, useState } from "react";
import confetti from "canvas-confetti";
import { RotateCw, Trophy } from "lucide-react";
import type { DrawParticipant, DrawWinner } from "../types/luckyDraw";
import { playTickSound, playWinFanfare } from "../utils/audio";

interface Props {
  participants: DrawParticipant[];
  targetWinner: DrawWinner;
  muted: boolean;
  isRevealed: boolean;
  onRevealComplete: () => void;
}

const SLICE_PALETTE = [
  { bg: "#0F1D3A", text: "#F8FAFC" },
  { bg: "#D4AF37", text: "#070D1A" },
  { bg: "#172A52", text: "#F8FAFC" },
  { bg: "#B8891F", text: "#070D1A" },
  { bg: "#1E3563", text: "#F8FAFC" },
  { bg: "#E5C158", text: "#070D1A" },
];

export function SpinningWheelStage({
  participants,
  targetWinner,
  muted,
  isRevealed,
  onRevealComplete,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rotationRef = useRef<number>(0);
  const [spinning, setSpinning] = useState(false);
  const animFrameRef = useRef<number>(0);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const drawWheel = (rot: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const size = 480;
    if (canvas.width !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const outerRadius = 224;
    const list = participants.length > 0 ? participants : [{ entryId: "0", entryCode: "---", participantName: "No Entries" }];
    const count = list.length;
    const sliceAngle = (Math.PI * 2) / count;

    // Outer metallic gold rim
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius + 10, 0, Math.PI * 2);
    ctx.fillStyle = "#12213F";
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#D4AF37";
    ctx.stroke();

    for (let i = 0; i < count; i++) {
      const startAngle = rot + i * sliceAngle;
      const endAngle = startAngle + sliceAngle;
      const palette = SLICE_PALETTE[i % SLICE_PALETTE.length];

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, outerRadius, startAngle, endAngle);
      ctx.closePath();
      ctx.fillStyle = palette.bg;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(255,255,255,0.18)";
      ctx.stroke();

      // Participant label along wedge radius
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(startAngle + sliceAngle / 2);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = palette.text;
      const fontSize = count > 24 ? 10 : count > 14 ? 12 : 14;
      ctx.font = `600 ${fontSize}px "DM Sans", sans-serif`;
      const rawName = list[i].participantName;
      const label = rawName.length > 18 ? `${rawName.slice(0, 16)}…` : rawName;
      ctx.fillText(label, outerRadius - 18, 0);
      ctx.restore();
    }

    // Perimeter pegs
    for (let i = 0; i < count; i++) {
      const pegAngle = rot + i * sliceAngle;
      const px = cx + Math.cos(pegAngle) * (outerRadius + 2);
      const py = cy + Math.sin(pegAngle) * (outerRadius + 2);
      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = "#F5C451";
      ctx.fill();
    }

    // Center hub
    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.fillStyle = "#070D1A";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#F5C451";
    ctx.stroke();

    ctx.fillStyle = "#F5C451";
    ctx.font = `700 11px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("DIGAF", cx, cy);

    ctx.restore();
  };

  useEffect(() => {
    drawWheel(rotationRef.current);
  }, [participants]);

  useEffect(() => {
    return () => cancelAnimationFrame(animFrameRef.current);
  }, []);

  const handleSpin = () => {
    if (spinning || participants.length === 0) return;
    const winnerIndex = participants.findIndex((p) => p.entryId === targetWinner.entryId);
    const safeIdx = winnerIndex >= 0 ? winnerIndex : 0;
    const count = participants.length;
    const sliceAngle = (Math.PI * 2) / count;

    // Align center of winner slice to top (-Math.PI / 2)
    const desiredMod = (-Math.PI / 2 - (safeIdx + 0.5) * sliceAngle) % (Math.PI * 2);
    const currentMod = rotationRef.current % (Math.PI * 2);
    let delta = desiredMod - currentMod;
    while (delta <= 0) delta += Math.PI * 2;
    const totalRotation = rotationRef.current + delta + 6 * Math.PI * 2;

    const startRot = rotationRef.current;
    const durationMs = 6200;
    const startTime = performance.now();
    let lastSliceTracker = -1;

    setSpinning(true);

    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 4.4);
      const currentRot = startRot + (totalRotation - startRot) * eased;
      rotationRef.current = currentRot;
      drawWheel(currentRot);

      // Detect pointer crossing slice boundaries for tick sound
      const normalizedTop = ((-Math.PI / 2 - currentRot) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      const currentSlice = Math.floor(normalizedTop / sliceAngle);
      if (currentSlice !== lastSliceTracker) {
        lastSliceTracker = currentSlice;
        playTickSound(mutedRef.current, 620 + (1 - t) * 240);
      }

      if (t < 1) {
        animFrameRef.current = requestAnimationFrame(step);
      } else {
        setSpinning(false);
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

    animFrameRef.current = requestAnimationFrame(step);
  };

  return (
    <div className="flex flex-col items-center gap-6">
      <div className="relative flex items-center justify-center">
        {/* Top pointer */}
        <div
          className="absolute -top-3 z-20 flex flex-col items-center pointer-events-none"
          aria-hidden="true"
        >
          <div className="h-0 w-0 border-l-[14px] border-r-[14px] border-t-[26px] border-l-transparent border-r-transparent border-t-amber-400 drop-shadow-[0_4px_10px_rgba(245,196,81,0.6)]" />
        </div>

        <canvas
          ref={canvasRef}
          className="h-[340px] w-[340px] sm:h-[440px] sm:w-[440px] lg:h-[480px] lg:w-[480px]"
        />
      </div>

      {!isRevealed ? (
        <button
          onClick={handleSpin}
          disabled={spinning}
          className="inline-flex items-center gap-2.5 rounded-xl bg-amber-400 px-7 py-3.5 text-base font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-60 whitespace-nowrap"
        >
          <RotateCw className={`h-5 w-5 ${spinning ? "animate-spin" : ""}`} />
          {spinning
            ? `Selecting Winner #${targetWinner.rank}...`
            : `Spin Wheel for Winner #${targetWinner.rank}`}
        </button>
      ) : (
        <div className="w-full max-w-lg rounded-2xl border border-amber-400/50 bg-[#0F1B35] p-6 text-center">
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
