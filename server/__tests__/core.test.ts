import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { computeEventFinancials } from "../finance";
import { evaluateVerifyPayload, verifyWebhookSignature } from "../verifyEt";
import { encryptSnapshotPayload, decryptSnapshotPayload } from "../backupService";
import { hashPassword, verifyPassword } from "../auth";

test("Financial calculations enforce owner deduction and pool sufficiency", () => {
  const summary = computeEventFinancials({
    eventId: "ev-1",
    mode: "paid",
    status: "open",
    entryPriceEtb: 20,
    totalVerifiedPayments: 500,
    verifiedPaymentsSumEtb: 10000,
    totalEntries: 500,
    ownerDeductionPct: 10,
    prizes: [
      { rank: 1, title: "Cash Grand Prize", prizeType: "Cash", allocationMode: "fixed", fixedAmountEtb: 5000, percentageShare: 0 },
      { rank: 2, title: "Mobile Package", prizeType: "Mobile", allocationMode: "fixed", fixedAmountEtb: 2500, percentageShare: 0 },
      { rank: 3, title: "Snacks / እርትብ", prizeType: "Snacks", allocationMode: "fixed", fixedAmountEtb: 1500, percentageShare: 0 },
    ],
  });

  assert.equal(summary.grossAmountEtb, 10000);
  assert.equal(summary.ownerDeductionEtb, 1000);
  assert.equal(summary.netPrizePoolEtb, 9000);
  assert.equal(summary.totalAllocatedEtb, 9000);
  assert.equal(summary.remainingBalanceEtb, 0);
  assert.equal(summary.isPoolSufficient, true);

  const insufficient = computeEventFinancials({
    eventId: "ev-2",
    mode: "paid",
    status: "open",
    entryPriceEtb: 20,
    totalVerifiedPayments: 10,
    verifiedPaymentsSumEtb: 200,
    totalEntries: 10,
    ownerDeductionPct: 10,
    prizes: [
      { rank: 1, title: "Too Big", prizeType: "Cash", allocationMode: "fixed", fixedAmountEtb: 500, percentageShare: 0 },
    ],
  });
  assert.equal(insufficient.netPrizePoolEtb, 180);
  assert.equal(insufficient.isPoolSufficient, false);
});

test("Verify.et evaluation rejects underpayment and mismatched recipient", () => {
  const underpaid = evaluateVerifyPayload(
    {
      success: true,
      status: "verified",
      data: { amount: 15, currency: "ETB", payer: "Abebe", recipient: "Zewdneh 0988286610" },
    },
    20
  );
  assert.equal(underpaid.status, "rejected");

  const wrongRecipient = evaluateVerifyPayload(
    {
      success: true,
      status: "verified",
      data: { amount: 20, currency: "ETB", payer: "Abebe", recipient: "Someone Else 0911000000" },
    },
    20
  );
  assert.equal(wrongRecipient.status, "rejected");

  const valid = evaluateVerifyPayload(
    {
      success: true,
      status: "verified",
      data: { amount: 20, currency: "ETB", payer: "Abebe", recipient: "Zewdneh Haile 0988286610" },
    },
    20
  );
  assert.equal(valid.status, "verified");
});

test("Verify.et webhook HMAC-SHA256 signature verification works and rejects tampering", () => {
  process.env.VERIFY_ET_WEBHOOK_SECRET = "whsec_test_secret_123";
  const ts = String(Date.now());
  const rawBody = JSON.stringify({ type: "verification.completed", data: { status: "verified" } });
  const sig = crypto.createHmac("sha256", "whsec_test_secret_123").update(`${ts}.${rawBody}`).digest("hex");

  assert.equal(verifyWebhookSignature({ timestampHeader: ts, signatureHeader: sig, rawBody }).valid, true);
  assert.equal(verifyWebhookSignature({ timestampHeader: ts, signatureHeader: sig, rawBody: rawBody + " " }).valid, false);
});

test("AES-256-GCM backup encryption roundtrip & scrypt password verification", () => {
  process.env.BACKUP_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const payload = JSON.stringify({ schema: "lucky_draw", tables: { users: [{ id: "1", name: "Zewdneh" }] } });
  const enc = encryptSnapshotPayload(payload);
  const dec = decryptSnapshotPayload({
    ciphertextBase64: enc.ciphertextBase64,
    ivBase64: enc.ivBase64,
    authTagBase64: enc.authTagBase64,
    expectedSha256: enc.sha256Checksum,
  });
  assert.equal(dec, payload);

  const hash = hashPassword("StrongPass!2026");
  assert.equal(verifyPassword("StrongPass!2026", hash), true);
  assert.equal(verifyPassword("WrongPass!2026", hash), false);
});
