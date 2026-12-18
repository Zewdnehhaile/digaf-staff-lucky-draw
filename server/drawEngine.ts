import crypto from "node:crypto";
import { withTransaction } from "./db";
import { loadEventFinancials } from "./finance";
import { writeAuditLog } from "./audit";

export interface ExecutedDrawResult {
  drawExecutionId: string;
  eventId: string;
  eventTitle: string;
  mode: "demo" | "paid";
  presentationMode: "wheel" | "rolling";
  csprngCommitHash: string;
  participants: Array<{ entryId: string; entryCode: string; participantName: string }>;
  winners: Array<{
    rank: number;
    entryId: string;
    entryCode: string;
    userId: string;
    participantName: string;
    prizeTitle: string;
    prizeType: string;
    awardedAmountEtb: number;
  }>;
  financialSummary: {
    totalEntries: number;
    grossAmountEtb: number;
    ownerDeductionPct: number;
    ownerDeductionEtb: number;
    netPrizePoolEtb: number;
    totalAllocatedEtb: number;
    remainingBalanceEtb: number;
  };
  executedAt: string;
}

export async function executeSecureLotteryDraw(params: {
  eventId: string;
  presentationMode: "wheel" | "rolling";
  actorUserId: string;
  actorName: string;
  ip: string;
}): Promise<ExecutedDrawResult> {
  return withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT * FROM lucky_draw.events WHERE id = $1 FOR UPDATE`,
      [params.eventId]
    );
    const event = evRes.rows[0];
    if (!event) {
      throw Object.assign(new Error("Lottery event not found."), { status: 404 });
    }
    if (event.status === "drawn") {
      throw Object.assign(new Error("This draw has already been executed and finalized."), { status: 409 });
    }
    if (event.status === "cancelled" || event.status === "draft") {
      throw Object.assign(new Error(`Cannot execute a draw while status is "${event.status}".`), { status: 400 });
    }

    // Legal Compliance Gate for Paid Events
    if (event.mode === "paid") {
      const compRes = await client.query(
        `
        SELECT id, is_approved, expiry_date, revoked_at
        FROM lucky_draw.compliance_records
        WHERE is_approved = TRUE AND revoked_at IS NULL
          AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        ORDER BY approved_at DESC NULLS LAST
        LIMIT 1
        `
      );
      if (compRes.rows.length === 0) {
        throw Object.assign(
          new Error("Regulatory Compliance Gate Locked: Paid draws cannot be executed without active Ethiopian regulatory authorization."),
          { status: 403 }
        );
      }
    }

    // Load financial summary and enforce pool sufficiency
    const finance = await loadEventFinancials(event.id, client);
    if (!finance.isPoolSufficient) {
      throw Object.assign(
        new Error(finance.insufficiencyReason || "Available prize pool funds are insufficient for configured prizes."),
        { status: 400 }
      );
    }

    // Load verified eligible entries
    const entriesRes = await client.query(
      `
      SELECT e.id AS entry_id, e.entry_code, e.user_id, e.participant_name
      FROM lucky_draw.entries e
      LEFT JOIN lucky_draw.payments p ON p.id = e.payment_id
      WHERE e.event_id = $1
        AND (
          ($2 = 'demo' AND e.is_demo = TRUE)
          OR ($2 = 'paid' AND e.is_demo = FALSE AND p.status = 'verified')
        )
      ORDER BY e.created_at ASC, e.id ASC
      `,
      [event.id, event.mode]
    );

    const allEntries = entriesRes.rows.map((r) => ({
      entryId: r.entry_id as string,
      entryCode: r.entry_code as string,
      userId: r.user_id as string,
      participantName: r.participant_name as string,
    }));

    if (allEntries.length === 0) {
      throw Object.assign(new Error("No eligible verified participants are enrolled in this event."), { status: 400 });
    }

    const winnerTargetCount = Math.min(Number(event.max_winners || 1), 3);
    if (!event.allow_repeat_winners && allEntries.length < winnerTargetCount) {
      throw Object.assign(
        new Error(`At least ${winnerTargetCount} unique participants are required to select ${winnerTargetCount} non-repeating winners (found ${allEntries.length}).`),
        { status: 400 }
      );
    }

    // Cryptographically secure selection using Node crypto.randomInt
    let candidatePool = [...allEntries];
    const selectedEntries: Array<{
      rank: number;
      entry: (typeof allEntries)[0];
      randomEntropyHex: string;
    }> = [];

    for (let rank = 1; rank <= winnerTargetCount; rank++) {
      const idx = crypto.randomInt(0, candidatePool.length);
      const chosen = candidatePool[idx];
      const entropyHex = crypto.randomBytes(16).toString("hex");
      selectedEntries.push({ rank, entry: chosen, randomEntropyHex: entropyHex });

      if (!event.allow_repeat_winners) {
        // Exclude same user OR entry so a single staff member cannot win multiple ranks unless explicitly allowed
        candidatePool = candidatePool.filter((c) => c.userId !== chosen.userId && c.entryId !== chosen.entryId);
        if (candidatePool.length === 0 && rank < winnerTargetCount) break;
      }
    }

    const commitHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          eventId: event.id,
          entryIds: allEntries.map((e) => e.entryId),
          picks: selectedEntries.map((s) => ({
            rank: s.rank,
            entryId: s.entry.entryId,
            entropy: s.randomEntropyHex,
          })),
          timestamp: Date.now(),
        })
      )
      .digest("hex");

    const basisGross = event.mode === "paid" ? finance.grossAmountEtb : finance.simulatedPoolEtb;
    const execRes = await client.query(
      `
      INSERT INTO lucky_draw.draw_executions (
        event_id, presentation_mode, csprng_commit_hash, total_entries,
        gross_amount_etb, owner_deduction_pct, owner_deduction_etb,
        net_prize_pool_etb, total_allocated_prizes_etb, remaining_balance_etb, executed_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id, executed_at
      `,
      [
        event.id,
        params.presentationMode,
        commitHash,
        allEntries.length,
        basisGross,
        finance.ownerDeductionPct,
        finance.ownerDeductionEtb,
        finance.netPrizePoolEtb,
        finance.totalAllocatedEtb,
        finance.remainingBalanceEtb,
        params.actorUserId,
      ]
    );
    const drawExecutionId = execRes.rows[0].id as string;
    const executedAt = new Date(execRes.rows[0].executed_at).toISOString();

    const winnersOut: ExecutedDrawResult["winners"] = [];
    for (const pick of selectedEntries) {
      const configuredPrize = finance.prizes.find((p) => p.rank === pick.rank);
      const prizeTitle = configuredPrize?.title || `Winner #${pick.rank} Prize`;
      const prizeType = configuredPrize?.prizeType || "Cash / Gift";
      const awardedAmount = configuredPrize?.computedAmountEtb ?? 0;

      await client.query(
        `
        INSERT INTO lucky_draw.winners (
          draw_execution_id, event_id, entry_id, user_id, prize_id, rank,
          participant_name, entry_code, prize_title, prize_type, awarded_amount_etb
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        `,
        [
          drawExecutionId,
          event.id,
          pick.entry.entryId,
          pick.entry.userId,
          configuredPrize?.id || null,
          pick.rank,
          pick.entry.participantName,
          pick.entry.entryCode,
          prizeTitle,
          prizeType,
          awardedAmount,
        ]
      );

      winnersOut.push({
        rank: pick.rank,
        entryId: pick.entry.entryId,
        entryCode: pick.entry.entryCode,
        userId: pick.entry.userId,
        participantName: pick.entry.participantName,
        prizeTitle,
        prizeType,
        awardedAmountEtb: awardedAmount,
      });
    }

    await client.query(
      `UPDATE lucky_draw.events SET status = 'drawn', finalized_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [event.id]
    );

    await writeAuditLog(
      {
        actor: { userId: params.actorUserId, name: params.actorName, role: "super_admin", ip: params.ip },
        action: "DRAW_EXECUTED",
        entityType: "draw_execution",
        entityId: drawExecutionId,
        after: {
          eventId: event.id,
          mode: event.mode,
          presentationMode: params.presentationMode,
          commitHash,
          winners: winnersOut,
        },
      },
      client
    );

    return {
      drawExecutionId,
      eventId: event.id,
      eventTitle: event.title,
      mode: event.mode,
      presentationMode: params.presentationMode,
      csprngCommitHash: commitHash,
      participants: allEntries.map((e) => ({
        entryId: e.entryId,
        entryCode: e.entryCode,
        participantName: e.participantName,
      })),
      winners: winnersOut,
      financialSummary: {
        totalEntries: allEntries.length,
        grossAmountEtb: basisGross,
        ownerDeductionPct: finance.ownerDeductionPct,
        ownerDeductionEtb: finance.ownerDeductionEtb,
        netPrizePoolEtb: finance.netPrizePoolEtb,
        totalAllocatedEtb: finance.totalAllocatedEtb,
        remainingBalanceEtb: finance.remainingBalanceEtb,
      },
      executedAt,
    };
  }, "SERIALIZABLE");
}
