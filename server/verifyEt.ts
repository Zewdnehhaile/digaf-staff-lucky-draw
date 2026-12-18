import crypto from "node:crypto";
import type pg from "pg";
import { getEnvConfig, normalizePhone } from "./config";
import { withTransaction } from "./db";
import { writeAuditLog } from "./audit";

export type NormalizedVerifyStatus = "pending" | "verified" | "failed" | "not_found" | "rejected";

export interface VerifyEtParsedResult {
  status: NormalizedVerifyStatus;
  requestId?: string;
  amount?: number;
  currency?: string;
  payer?: string;
  recipient?: string;
  reason?: string;
  rawPayload: Record<string, any>;
}

function recipientMatchesConfigured(recipientRaw: string): boolean {
  const { telebirrAccountHolder, telebirrAccountPhone } = getEnvConfig();
  const norm = recipientRaw.toLowerCase().trim();
  const digits = recipientRaw.replace(/\D/g, "");
  const expectedDigits = normalizePhone(telebirrAccountPhone); // e.g. 0988286610
  const expectedCore = expectedDigits.startsWith("0") ? expectedDigits.slice(1) : expectedDigits; // 988286610

  const holderWords = telebirrAccountHolder
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const matchesPhone = Boolean(expectedCore && digits.includes(expectedCore));
  const matchesHolder = holderWords.length > 0 && holderWords.every((w) => norm.includes(w));
  return matchesPhone || matchesHolder;
}

export function evaluateVerifyPayload(
  payload: Record<string, any>,
  expectedAmountEtb: number
): VerifyEtParsedResult {
  const data = (payload?.data && typeof payload.data === "object" ? payload.data : payload) as Record<string, any>;
  const rawStatus = String(payload?.status || data?.status || "").toLowerCase().trim();
  const requestId = payload?.requestId || data?.requestId || payload?.transaction_id || data?.transaction_id || undefined;

  if (rawStatus === "not-found" || rawStatus === "not_found") {
    return {
      status: "not_found",
      requestId,
      reason: payload?.message || data?.message || "Telebirr transaction reference was not found on Verify.et.",
      rawPayload: payload,
    };
  }

  if (rawStatus === "pending" || rawStatus === "processing" || rawStatus === "queued") {
    return {
      status: "pending",
      requestId,
      reason: payload?.message || "Verification is pending asynchronous completion from Verify.et.",
      rawPayload: payload,
    };
  }

  if (rawStatus === "failed" || rawStatus === "error" || payload?.verified === false && rawStatus !== "") {
    return {
      status: "failed",
      requestId,
      reason: payload?.message || data?.message || "Verify.et marked this transaction verification as failed.",
      rawPayload: payload,
    };
  }

  const isSuccess =
    rawStatus === "verified" ||
    rawStatus === "completed" ||
    rawStatus === "success" ||
    payload?.verified === true ||
    data?.verified === true;

  if (!isSuccess) {
    return {
      status: requestId ? "pending" : "failed",
      requestId,
      reason: payload?.message || "Verification did not confirm a completed Telebirr transfer.",
      rawPayload: payload,
    };
  }

  const amount = Number(data?.amount ?? data?.settledAmount ?? payload?.amount ?? 0);
  const currency = String(data?.currency || payload?.currency || "ETB").toUpperCase().trim();
  const payer = String(
    data?.payer || data?.payerName || data?.sender || data?.senderName || ""
  ).trim();
  const recipient = [
    data?.recipient,
    data?.recipientName,
    data?.receiver,
    data?.receiverName,
    data?.receiverAccount,
    data?.creditedPartyName,
    data?.creditedPartyAccountNo,
  ]
    .filter(Boolean)
    .map((v) => String(v).trim())
    .join(" · ");

  if (currency !== "ETB") {
    return {
      status: "rejected",
      requestId,
      amount,
      currency,
      payer,
      recipient,
      reason: `Currency mismatch: received ${currency}, expected ETB.`,
      rawPayload: payload,
    };
  }

  if (!Number.isFinite(amount) || amount + 0.001 < expectedAmountEtb) {
    return {
      status: "rejected",
      requestId,
      amount,
      currency,
      payer,
      recipient,
      reason: `Amount mismatch: verified ${amount.toFixed(2)} ETB, required ${expectedAmountEtb.toFixed(2)} ETB.`,
      rawPayload: payload,
    };
  }

  if (!recipient || !recipientMatchesConfigured(recipient)) {
    const { telebirrAccountHolder, telebirrAccountPhone } = getEnvConfig();
    return {
      status: "rejected",
      requestId,
      amount,
      currency,
      payer,
      recipient,
      reason: `Recipient mismatch: verified recipient "${recipient || "Unknown"}" does not match ${telebirrAccountHolder} (${telebirrAccountPhone}).`,
      rawPayload: payload,
    };
  }

  return {
    status: "verified",
    requestId,
    amount,
    currency,
    payer,
    recipient,
    rawPayload: payload,
  };
}

export async function callVerifyEtTelebirr(params: {
  transactionNumber: string;
  idempotencyKey: string;
  expectedAmountEtb: number;
}): Promise<VerifyEtParsedResult> {
  const { verifyEtApiKey, verifyEtBaseUrl } = getEnvConfig();
  if (!verifyEtApiKey) {
    throw Object.assign(
      new Error("VERIFY_ET_API_KEY is not configured on the server. Telebirr payment verification cannot run without it."),
      { status: 503 }
    );
  }

  const res = await fetch(`${verifyEtBaseUrl}/api/verify?waitMs=5000`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": verifyEtApiKey,
      "Idempotency-Key": params.idempotencyKey,
    },
    body: JSON.stringify({
      bank: "telebirr",
      transactionNumber: params.transactionNumber.trim(),
    }),
    signal: AbortSignal.timeout(15000),
  });

  const json = (await res.json().catch(() => ({}))) as Record<string, any>;

  if (res.status === 202) {
    return {
      status: "pending",
      requestId: json?.requestId || json?.data?.requestId,
      reason: json?.message || "Verification accepted (202) and awaiting asynchronous webhook confirmation.",
      rawPayload: json,
    };
  }

  if (res.status === 404) {
    return {
      status: "not_found",
      requestId: json?.requestId,
      reason: json?.message || "Transaction reference not found on Verify.et.",
      rawPayload: json,
    };
  }

  if (!res.ok) {
    return {
      status: res.status >= 500 ? "pending" : "failed",
      requestId: json?.requestId,
      reason: json?.message || json?.error || `Verify.et returned HTTP ${res.status}`,
      rawPayload: json,
    };
  }

  return evaluateVerifyPayload(json, params.expectedAmountEtb);
}

export function verifyWebhookSignature(params: {
  timestampHeader: string;
  signatureHeader: string;
  rawBody: string;
}): { valid: boolean; reason?: string } {
  const { verifyEtWebhookSecret } = getEnvConfig();
  if (!verifyEtWebhookSecret) {
    return { valid: false, reason: "VERIFY_ET_WEBHOOK_SECRET is not configured on the server." };
  }
  const ts = params.timestampHeader.trim();
  const sig = params.signatureHeader.trim();
  if (!ts || !sig) {
    return { valid: false, reason: "Missing X-Webhook-Timestamp or X-Webhook-Signature header." };
  }

  const parsedMs = /^\d+$/.test(ts)
    ? (ts.length <= 10 ? Number(ts) * 1000 : Number(ts))
    : Date.parse(ts);
  if (!Number.isFinite(parsedMs) || Math.abs(Date.now() - parsedMs) > 5 * 60 * 1000) {
    return { valid: false, reason: "Webhook timestamp is invalid or outside the 5-minute tolerance window." };
  }

  const signedPayload = `${ts}.${params.rawBody}`;
  const expectedHex = crypto
    .createHmac("sha256", verifyEtWebhookSecret)
    .update(signedPayload)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedHex, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: "Invalid HMAC-SHA256 webhook signature." };
  }

  return { valid: true };
}

export async function finalizeVerifiedPaymentAndCreateEntry(
  client: pg.PoolClient,
  params: {
    paymentId: string;
    parsed: VerifyEtParsedResult;
    actorName: string;
    actorRole: string;
    ip: string;
  }
): Promise<{ entryId: string | null; status: NormalizedVerifyStatus }> {
  const payRes = await client.query(
    `
    SELECT p.*, e.status AS event_status, e.mode AS event_mode, u.full_name AS user_full_name
    FROM lucky_draw.payments p
    JOIN lucky_draw.events e ON e.id = p.event_id
    JOIN lucky_draw.users u ON u.id = p.user_id
    WHERE p.id = $1
    FOR UPDATE
    `,
    [params.paymentId]
  );
  const payment = payRes.rows[0];
  if (!payment) {
    throw Object.assign(new Error("Payment record not found."), { status: 404 });
  }

  // Never downgrade an already verified payment
  if (payment.status === "verified") {
    const existingEntry = await client.query(`SELECT id FROM lucky_draw.entries WHERE payment_id = $1 LIMIT 1`, [payment.id]);
    return { entryId: existingEntry.rows[0]?.id || null, status: "verified" };
  }

  const nextStatus = params.parsed.status;
  await client.query(
    `
    UPDATE lucky_draw.payments
    SET status = $1,
        verify_request_id = COALESCE($2, verify_request_id),
        verified_amount_etb = COALESCE($3, verified_amount_etb),
        currency = COALESCE($4, currency),
        payer_info = COALESCE(NULLIF($5, ''), payer_info),
        recipient_info = COALESCE(NULLIF($6, ''), recipient_info),
        failure_reason = $7,
        raw_response_json = $8::jsonb,
        verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END,
        updated_at = NOW()
    WHERE id = $9
    `,
    [
      nextStatus,
      params.parsed.requestId || null,
      params.parsed.amount ?? null,
      params.parsed.currency || "ETB",
      params.parsed.payer || "",
      params.parsed.recipient || "",
      params.parsed.reason || "",
      JSON.stringify(params.parsed.rawPayload || {}),
      payment.id,
    ]
  );

  let entryId: string | null = null;
  if (nextStatus === "verified") {
    const entryCode = `DL-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const entryRes = await client.query(
      `
      INSERT INTO lucky_draw.entries (event_id, user_id, payment_id, entry_code, participant_name, is_demo)
      VALUES ($1, $2, $3, $4, $5, FALSE)
      ON CONFLICT (payment_id) DO NOTHING
      RETURNING id
      `,
      [payment.event_id, payment.user_id, payment.id, entryCode, payment.user_full_name]
    );
    entryId = entryRes.rows[0]?.id || null;
  }

  await writeAuditLog(
    {
      actor: { userId: payment.user_id, name: params.actorName, role: params.actorRole, ip: params.ip },
      action: `PAYMENT_${nextStatus.toUpperCase()}`,
      entityType: "payment",
      entityId: payment.id,
      before: { status: payment.status },
      after: {
        status: nextStatus,
        transactionNumber: payment.transaction_number,
        verifiedAmount: params.parsed.amount ?? null,
        entryId,
        reason: params.parsed.reason || null,
      },
    },
    client
  );

  return { entryId, status: nextStatus };
}

export async function processVerifyEtWebhookEvent(params: {
  eventId: string;
  eventType: string;
  payload: Record<string, any>;
  ip: string;
}): Promise<{ processed: boolean; duplicate?: boolean; status?: string }> {
  return withTransaction(async (client) => {
    const existingWebhook = await client.query(
      `SELECT event_id FROM lucky_draw.verify_webhook_events WHERE event_id = $1 LIMIT 1`,
      [params.eventId]
    );
    if (existingWebhook.rows.length > 0) {
      return { processed: true, duplicate: true };
    }

    await client.query(
      `
      INSERT INTO lucky_draw.verify_webhook_events (event_id, event_type, signature_valid, payload_json)
      VALUES ($1, $2, TRUE, $3::jsonb)
      `,
      [params.eventId, params.eventType, JSON.stringify(params.payload)]
    );

    const data = (params.payload?.data && typeof params.payload.data === "object"
      ? params.payload.data
      : params.payload) as Record<string, any>;

    const reqId = String(params.payload?.requestId || data?.requestId || data?.transaction_id || "").trim();
    const txNum = String(data?.transactionNumber || data?.reference || params.payload?.transactionNumber || "").trim();

    const payRes = await client.query(
      `
      SELECT id, expected_amount_etb FROM lucky_draw.payments
      WHERE ($1 <> '' AND verify_request_id = $1)
         OR ($2 <> '' AND LOWER(transaction_number) = LOWER($2))
      LIMIT 1
      `,
      [reqId, txNum]
    );

    const payment = payRes.rows[0];
    if (!payment) {
      await writeAuditLog(
        {
          actor: { name: "Verify.et Webhook", role: "system", ip: params.ip },
          action: "VERIFY_ET_WEBHOOK_UNMATCHED",
          entityType: "webhook",
          entityId: params.eventId,
          after: { reqId, txNum, eventType: params.eventType },
        },
        client
      );
      return { processed: true, status: "unmatched" };
    }

    const parsed = evaluateVerifyPayload(params.payload, Number(payment.expected_amount_etb));
    const finalized = await finalizeVerifiedPaymentAndCreateEntry(client, {
      paymentId: payment.id,
      parsed,
      actorName: "Verify.et Webhook",
      actorRole: "system",
      ip: params.ip,
    });

    return { processed: true, status: finalized.status };
  }, "SERIALIZABLE");
}
