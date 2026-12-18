import type pg from "pg";
import { getPool } from "./db";

export interface PrizeInput {
  id?: string;
  rank: number;
  title: string;
  prizeType: string;
  allocationMode: "fixed" | "percentage";
  fixedAmountEtb: number;
  percentageShare: number;
  notes?: string;
}

export interface ComputedPrize extends PrizeInput {
  computedAmountEtb: number;
}

export interface EventFinancialSummary {
  eventId: string;
  mode: "demo" | "paid";
  status: string;
  entryPriceEtb: number;
  totalVerifiedPayments: number;
  totalEntries: number;
  grossAmountEtb: number;
  simulatedPoolEtb: number;
  effectivePoolBasisEtb: number;
  ownerDeductionPct: number;
  ownerDeductionEtb: number;
  netPrizePoolEtb: number;
  prizes: ComputedPrize[];
  totalAllocatedEtb: number;
  remainingBalanceEtb: number;
  isPoolSufficient: boolean;
  insufficiencyReason: string | null;
}

export function roundEtb(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function computeEventFinancials(params: {
  eventId: string;
  mode: "demo" | "paid";
  status: string;
  entryPriceEtb: number;
  totalVerifiedPayments: number;
  verifiedPaymentsSumEtb: number;
  totalEntries: number;
  ownerDeductionPct: number;
  prizes: PrizeInput[];
}): EventFinancialSummary {
  const pct = Math.min(100, Math.max(0, Number(params.ownerDeductionPct || 0)));
  const grossAmountEtb = params.mode === "paid" ? roundEtb(params.verifiedPaymentsSumEtb) : 0;
  const simulatedPoolEtb = params.mode === "demo" ? roundEtb(params.totalEntries * params.entryPriceEtb) : grossAmountEtb;
  const effectivePoolBasisEtb = params.mode === "paid" ? grossAmountEtb : simulatedPoolEtb;

  const ownerDeductionEtb = roundEtb((effectivePoolBasisEtb * pct) / 100);
  const netPrizePoolEtb = roundEtb(effectivePoolBasisEtb - ownerDeductionEtb);

  const computedPrizes: ComputedPrize[] = [...params.prizes]
    .sort((a, b) => a.rank - b.rank)
    .map((p) => {
      const amount =
        p.allocationMode === "percentage"
          ? roundEtb((netPrizePoolEtb * Number(p.percentageShare || 0)) / 100)
          : roundEtb(Number(p.fixedAmountEtb || 0));
      return {
        ...p,
        computedAmountEtb: amount,
      };
    });

  const totalAllocatedEtb = roundEtb(computedPrizes.reduce((sum, p) => sum + p.computedAmountEtb, 0));
  const remainingBalanceEtb = roundEtb(netPrizePoolEtb - totalAllocatedEtb);

  const totalPctShares = computedPrizes
    .filter((p) => p.allocationMode === "percentage")
    .reduce((sum, p) => sum + Number(p.percentageShare || 0), 0);

  let isPoolSufficient = true;
  let insufficiencyReason: string | null = null;

  if (totalPctShares > 100.001) {
    isPoolSufficient = false;
    insufficiencyReason = `Percentage prize shares total ${roundEtb(totalPctShares)}%, exceeding 100% of the net prize pool.`;
  } else if (totalAllocatedEtb > netPrizePoolEtb + 0.01) {
    isPoolSufficient = false;
    insufficiencyReason = `Allocated prizes (${totalAllocatedEtb.toFixed(2)} ETB) exceed available ${params.mode === "demo" ? "demo " : ""}net prize pool (${netPrizePoolEtb.toFixed(2)} ETB) by ${(totalAllocatedEtb - netPrizePoolEtb).toFixed(2)} ETB.`;
  }

  return {
    eventId: params.eventId,
    mode: params.mode,
    status: params.status,
    entryPriceEtb: roundEtb(params.entryPriceEtb),
    totalVerifiedPayments: params.totalVerifiedPayments,
    totalEntries: params.totalEntries,
    grossAmountEtb,
    simulatedPoolEtb,
    effectivePoolBasisEtb,
    ownerDeductionPct: pct,
    ownerDeductionEtb,
    netPrizePoolEtb,
    prizes: computedPrizes,
    totalAllocatedEtb,
    remainingBalanceEtb,
    isPoolSufficient,
    insufficiencyReason,
  };
}

export async function loadEventFinancials(eventId: string, client?: pg.PoolClient): Promise<EventFinancialSummary> {
  const executor = client || getPool();
  const evRes = await executor.query(
    `SELECT id, mode, status, entry_price_etb, owner_deduction_pct FROM lucky_draw.events WHERE id = $1 LIMIT 1`,
    [eventId]
  );
  const ev = evRes.rows[0];
  if (!ev) {
    throw Object.assign(new Error("Lottery event not found."), { status: 404 });
  }

  const payRes = await executor.query(
    `
    SELECT COUNT(*)::int AS cnt, COALESCE(SUM(verified_amount_etb), 0)::numeric AS total
    FROM lucky_draw.payments
    WHERE event_id = $1 AND status = 'verified'
    `,
    [eventId]
  );

  const entryRes = await executor.query(
    `SELECT COUNT(*)::int AS cnt FROM lucky_draw.entries WHERE event_id = $1`,
    [eventId]
  );

  const prizeRes = await executor.query(
    `
    SELECT id, rank, title, prize_type, allocation_mode, fixed_amount_etb, percentage_share, notes
    FROM lucky_draw.event_prizes
    WHERE event_id = $1
    ORDER BY rank ASC
    `,
    [eventId]
  );

  return computeEventFinancials({
    eventId: ev.id,
    mode: ev.mode,
    status: ev.status,
    entryPriceEtb: Number(ev.entry_price_etb),
    totalVerifiedPayments: Number(payRes.rows[0]?.cnt || 0),
    verifiedPaymentsSumEtb: Number(payRes.rows[0]?.total || 0),
    totalEntries: Number(entryRes.rows[0]?.cnt || 0),
    ownerDeductionPct: Number(ev.owner_deduction_pct),
    prizes: prizeRes.rows.map((r) => ({
      id: r.id,
      rank: Number(r.rank),
      title: r.title,
      prizeType: r.prize_type,
      allocationMode: r.allocation_mode,
      fixedAmountEtb: Number(r.fixed_amount_etb),
      percentageShare: Number(r.percentage_share),
      notes: r.notes || "",
    })),
  });
}
