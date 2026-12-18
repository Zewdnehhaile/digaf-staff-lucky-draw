import crypto from "node:crypto";
import type { Express } from "express";
import { getClientIp, getEnvConfig, normalizePhone } from "./config";
import { ensureLuckyDrawSchema, getPool, isDatabaseConfigured, withTransaction } from "./db";
import { hashPassword, requireAuth, requireSuperAdmin } from "./auth";
import { sendTelegramAlert, writeAuditLog } from "./audit";
import { loadEventFinancials, type PrizeInput } from "./finance";
import { callVerifyEtTelebirr, finalizeVerifiedPaymentAndCreateEntry } from "./verifyEt";
import { executeSecureLotteryDraw } from "./drawEngine";
import {
  restoreFromEncryptedFirebaseBackup,
  runEncryptedFirebaseBackup,
  verifyAndDownloadFirebaseBackup,
} from "./backupService";
import { rateLimitMiddleware } from "./rateLimit";

async function hasActiveComplianceApproval(): Promise<{ approved: boolean; record: any | null }> {
  const p = getPool();
  const res = await p.query(
    `
    SELECT * FROM lucky_draw.compliance_records
    WHERE is_approved = TRUE AND revoked_at IS NULL
      AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
    ORDER BY approved_at DESC NULLS LAST, created_at DESC
    LIMIT 1
    `
  );
  return { approved: res.rows.length > 0, record: res.rows[0] || null };
}

export function registerApiRoutes(app: Express): void {
  app.get("/api/health", async (_req, res) => {
    const env = getEnvConfig();
    let dbConnected = false;
    let dbError: string | null = null;
    if (isDatabaseConfigured()) {
      try {
        await ensureLuckyDrawSchema();
        await getPool().query("SELECT 1");
        dbConnected = true;
      } catch (err: any) {
        dbError = err?.message || "Database connection failed";
      }
    }
    res.json({
      ok: dbConnected,
      app: "digaf-staff-lucky-draw",
      dbConfigured: isDatabaseConfigured(),
      dbConnected,
      dbError,
      verifyEtConfigured: Boolean(env.verifyEtApiKey),
      verifyEtWebhookConfigured: Boolean(env.verifyEtWebhookSecret),
      firebaseBackupConfigured: Boolean(env.firebaseProjectId && env.firebaseClientEmail && env.firebasePrivateKey && env.backupEncryptionKey),
      telegramAlertsConfigured: Boolean(env.telegramBotToken && env.telegramChatId),
      timestamp: new Date().toISOString(),
    });
  });

  // ------------------------------------------------------------------
  // STAFF ROUTES (Authenticated Staff & Super Admin)
  // ------------------------------------------------------------------
  app.get("/api/staff/overview", requireAuth, async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const userId = req.authUser!.id;
      const compliance = await hasActiveComplianceApproval();
      const settingsRes = await p.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`);
      const platformConfig = settingsRes.rows[0]?.value_json || {};

      const eventsRes = await p.query(
        `
        SELECT e.*,
          (SELECT COUNT(*)::int FROM lucky_draw.entries en WHERE en.event_id = e.id) AS total_entries,
          (SELECT COUNT(*)::int FROM lucky_draw.entries en WHERE en.event_id = e.id AND en.user_id = $1) AS my_entries
        FROM lucky_draw.events e
        WHERE e.status IN ('open', 'closed', 'drawn')
        ORDER BY e.created_at DESC
        LIMIT 30
        `,
        [userId]
      );

      const prizesRes = await p.query(`SELECT * FROM lucky_draw.event_prizes ORDER BY rank ASC`);
      const prizesByEvent = new Map<string, any[]>();
      for (const row of prizesRes.rows) {
        const list = prizesByEvent.get(row.event_id) || [];
        list.push(row);
        prizesByEvent.set(row.event_id, list);
      }

      const myPaymentsRes = await p.query(
        `
        SELECT p.*, e.title AS event_title
        FROM lucky_draw.payments p
        JOIN lucky_draw.events e ON e.id = p.event_id
        WHERE p.user_id = $1
        ORDER BY p.created_at DESC
        LIMIT 50
        `,
        [userId]
      );

      const myEntriesRes = await p.query(
        `
        SELECT en.*, e.title AS event_title, e.mode AS event_mode, e.status AS event_status
        FROM lucky_draw.entries en
        JOIN lucky_draw.events e ON e.id = en.event_id
        WHERE en.user_id = $1
        ORDER BY en.created_at DESC
        LIMIT 50
        `,
        [userId]
      );

      const winnersRes = await p.query(
        `
        SELECT w.*, e.title AS event_title, e.mode AS event_mode
        FROM lucky_draw.winners w
        JOIN lucky_draw.events e ON e.id = w.event_id
        WHERE e.status = 'drawn'
        ORDER BY w.announced_at DESC, w.rank ASC
        LIMIT 60
        `
      );

      return res.json({
        complianceApproved: compliance.approved,
        telebirrConfig: {
          provider: "Telebirr",
          accountHolder: platformConfig.accountHolder || getEnvConfig().telebirrAccountHolder,
          phoneNumber: platformConfig.phoneNumber || getEnvConfig().telebirrAccountPhone,
          defaultEntryPriceEtb: Number(platformConfig.defaultEntryPriceEtb || getEnvConfig().defaultEntryPriceEtb),
          instructions: platformConfig.instructions || "",
        },
        events: eventsRes.rows.map((ev) => ({
          ...ev,
          entry_price_etb: Number(ev.entry_price_etb),
          prizes: prizesByEvent.get(ev.id) || [],
        })),
        myPayments: myPaymentsRes.rows,
        myEntries: myEntriesRes.rows,
        publishedWinners: winnersRes.rows,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load staff overview." });
    }
  });

  app.post("/api/events/:id/demo-enter", requireAuth, rateLimitMiddleware("demo_enter", 20, 60_000), async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const entry = await withTransaction(async (client) => {
        const evRes = await client.query(`SELECT * FROM lucky_draw.events WHERE id = $1 FOR UPDATE`, [eventId]);
        const ev = evRes.rows[0];
        if (!ev) throw Object.assign(new Error("Event not found."), { status: 404 });
        if (ev.mode !== "demo") {
          throw Object.assign(new Error("Free entry is only permitted on Demonstration Mode events."), { status: 400 });
        }
        if (ev.status !== "open") {
          throw Object.assign(new Error("This demonstration event is not open for entries."), { status: 400 });
        }
        if (new Date(ev.participation_deadline).getTime() < Date.now()) {
          throw Object.assign(new Error("Participation deadline has passed."), { status: 400 });
        }

        const existing = await client.query(
          `SELECT id FROM lucky_draw.entries WHERE event_id = $1 AND user_id = $2 AND is_demo = TRUE LIMIT 1`,
          [eventId, user.id]
        );
        if (existing.rows.length > 0 && user.role !== "super_admin") {
          throw Object.assign(new Error("You have already joined this demonstration event."), { status: 409 });
        }

        const entryCode = `DEMO-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        const ins = await client.query(
          `
          INSERT INTO lucky_draw.entries (event_id, user_id, payment_id, entry_code, participant_name, is_demo)
          VALUES ($1, $2, NULL, $3, $4, TRUE)
          RETURNING *
          `,
          [eventId, user.id, entryCode, user.fullName]
        );

        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: user.role, ip },
            action: "DEMO_ENTRY_CREATED",
            entityType: "entry",
            entityId: ins.rows[0].id,
            after: { eventId, entryCode },
          },
          client
        );

        return ins.rows[0];
      });

      return res.status(201).json({ entry });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to enter demo draw." });
    }
  });

  app.post("/api/payments/submit", requireAuth, rateLimitMiddleware("payment_submit", 10, 60_000), async (req, res) => {
    try {
      const { eventId, transactionNumber } = req.body || {};
      const cleanTx = String(transactionNumber || "").trim();
      if (!eventId || cleanTx.length < 4 || cleanTx.length > 100) {
        return res.status(400).json({ error: "Event ID and valid Telebirr transaction number are required." });
      }

      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      // Step 1: Atomic pre-check & pending record creation (prevents duplicates & unapproved paid entries)
      const created = await withTransaction(async (client) => {
        const comp = await client.query(
          `
          SELECT id FROM lucky_draw.compliance_records
          WHERE is_approved = TRUE AND revoked_at IS NULL
            AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
          LIMIT 1
          `
        );
        if (comp.rows.length === 0) {
          throw Object.assign(
            new Error("Paid entries are disabled until Ethiopian regulatory authorization is approved by Super Admin."),
            { status: 403 }
          );
        }

        const evRes = await client.query(`SELECT * FROM lucky_draw.events WHERE id = $1 FOR UPDATE`, [eventId]);
        const ev = evRes.rows[0];
        if (!ev) throw Object.assign(new Error("Event not found."), { status: 404 });
        if (ev.mode !== "paid") {
          throw Object.assign(new Error("Telebirr payments are only accepted on authorized Paid events."), { status: 400 });
        }
        if (ev.status !== "open") {
          throw Object.assign(new Error("This draw event is currently closed for new entries."), { status: 400 });
        }
        if (new Date(ev.participation_deadline).getTime() < Date.now()) {
          throw Object.assign(new Error("Participation deadline for this event has passed."), { status: 400 });
        }

        const dupTx = await client.query(
          `SELECT id, status FROM lucky_draw.payments WHERE LOWER(transaction_number) = LOWER($1) LIMIT 1`,
          [cleanTx]
        );
        if (dupTx.rows.length > 0) {
          throw Object.assign(
            new Error(`Duplicate transaction reference: "${cleanTx}" has already been submitted (${dupTx.rows[0].status}).`),
            { status: 409 }
          );
        }

        const payIns = await client.query(
          `
          INSERT INTO lucky_draw.payments (
            event_id, user_id, provider, transaction_number, expected_amount_etb, status
          )
          VALUES ($1, $2, 'telebirr', $3, $4, 'pending')
          RETURNING *
          `,
          [ev.id, user.id, cleanTx, ev.entry_price_etb]
        );

        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: user.role, ip },
            action: "PAYMENT_SUBMITTED",
            entityType: "payment",
            entityId: payIns.rows[0].id,
            after: { eventId: ev.id, transactionNumber: cleanTx, expectedAmountEtb: Number(ev.entry_price_etb) },
          },
          client
        );

        return { payment: payIns.rows[0], expectedAmountEtb: Number(ev.entry_price_etb) };
      }, "SERIALIZABLE");

      // Step 2: Call Verify.et securely from backend
      let parsed;
      try {
        parsed = await callVerifyEtTelebirr({
          transactionNumber: cleanTx,
          idempotencyKey: `ld_pay_${created.payment.id}_1`,
          expectedAmountEtb: created.expectedAmountEtb,
        });
      } catch (verifyErr: any) {
        await getPool().query(
          `UPDATE lucky_draw.payments SET failure_reason = $1, updated_at = NOW() WHERE id = $2`,
          [verifyErr?.message || "Verify.et unavailable", created.payment.id]
        );
        return res.status(verifyErr?.status || 502).json({
          error: verifyErr?.message || "Payment saved as pending, but Verify.et verification could not complete.",
          paymentId: created.payment.id,
          status: "pending",
        });
      }

      // Step 3: Persist verification outcome and issue entry ONLY if verified
      const finalized = await withTransaction(async (client) => {
        return finalizeVerifiedPaymentAndCreateEntry(client, {
          paymentId: created.payment.id,
          parsed,
          actorName: user.fullName,
          actorRole: user.role,
          ip,
        });
      }, "SERIALIZABLE");

      return res.status(200).json({
        paymentId: created.payment.id,
        status: finalized.status,
        entryId: finalized.entryId,
        reason: parsed.reason || null,
      });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to submit Telebirr payment." });
    }
  });

  app.post("/api/payments/:id/recheck", requireAuth, rateLimitMiddleware("payment_recheck", 12, 60_000), async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const paymentId = String(req.params.id || "");
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;
      const p = getPool();

      const payRes = await p.query(`SELECT * FROM lucky_draw.payments WHERE id = $1 LIMIT 1`, [paymentId]);
      const payment = payRes.rows[0];
      if (!payment) return res.status(404).json({ error: "Payment not found." });
      if (payment.user_id !== user.id && user.role !== "super_admin") {
        return res.status(403).json({ error: "Not authorized to recheck this payment." });
      }
      if (payment.status === "verified") {
        return res.json({ status: "verified", message: "Payment is already verified." });
      }
      if (payment.status === "rejected") {
        return res.status(400).json({ error: `Payment was rejected: ${payment.failure_reason}` });
      }

      const nextAttempt = Number(payment.attempts || 1) + 1;
      await p.query(`UPDATE lucky_draw.payments SET attempts = $1, updated_at = NOW() WHERE id = $2`, [nextAttempt, paymentId]);

      const parsed = await callVerifyEtTelebirr({
        transactionNumber: payment.transaction_number,
        idempotencyKey: `ld_pay_${payment.id}_${nextAttempt}`,
        expectedAmountEtb: Number(payment.expected_amount_etb),
      });

      const finalized = await withTransaction(async (client) => {
        return finalizeVerifiedPaymentAndCreateEntry(client, {
          paymentId: payment.id,
          parsed,
          actorName: user.fullName,
          actorRole: user.role,
          ip,
        });
      }, "SERIALIZABLE");

      return res.json({
        paymentId: payment.id,
        status: finalized.status,
        entryId: finalized.entryId,
        reason: parsed.reason || null,
      });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to recheck payment." });
    }
  });

  // ------------------------------------------------------------------
  // SUPER ADMIN ROUTES
  // ------------------------------------------------------------------
  app.get("/api/admin/dashboard", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const [
        usersCountRes,
        entriesCountRes,
        paymentStatsRes,
        winnersCountRes,
        recentEventsRes,
        recentTxRes,
        complianceRes,
        lastBackupRes,
        settingsRes,
      ] = await Promise.all([
        p.query(`SELECT COUNT(*)::int AS cnt FROM lucky_draw.users`),
        p.query(`SELECT COUNT(DISTINCT user_id)::int AS verified_participants, COUNT(*)::int AS total_entries FROM lucky_draw.entries`),
        p.query(`
          SELECT
            COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_payments,
            COUNT(*) FILTER (WHERE status IN ('rejected', 'failed', 'not_found'))::int AS rejected_payments,
            COUNT(*) FILTER (WHERE status = 'verified')::int AS verified_payments,
            COALESCE(SUM(verified_amount_etb) FILTER (WHERE status = 'verified'), 0)::numeric AS total_verified_revenue
          FROM lucky_draw.payments
        `),
        p.query(`SELECT COUNT(*)::int AS cnt FROM lucky_draw.winners`),
        p.query(`
          SELECT e.*,
            (SELECT COUNT(*)::int FROM lucky_draw.entries en WHERE en.event_id = e.id) AS entry_count
          FROM lucky_draw.events e
          ORDER BY e.created_at DESC
          LIMIT 8
        `),
        p.query(`
          SELECT pay.*, u.full_name AS user_name, u.phone AS user_phone, e.title AS event_title
          FROM lucky_draw.payments pay
          JOIN lucky_draw.users u ON u.id = pay.user_id
          JOIN lucky_draw.events e ON e.id = pay.event_id
          ORDER BY pay.created_at DESC
          LIMIT 10
        `),
        hasActiveComplianceApproval(),
        p.query(`SELECT * FROM lucky_draw.backup_runs ORDER BY started_at DESC LIMIT 1`),
        p.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`),
      ]);

      // Aggregate deduction & available prize pool across all active/completed paid events
      const allPaidEvents = await p.query(`SELECT id FROM lucky_draw.events WHERE mode = 'paid'`);
      let totalOwnerDeductionEtb = 0;
      let totalAvailablePrizePoolEtb = 0;
      for (const row of allPaidEvents.rows) {
        const fin = await loadEventFinancials(row.id);
        totalOwnerDeductionEtb += fin.ownerDeductionEtb;
        totalAvailablePrizePoolEtb += fin.netPrizePoolEtb;
      }

      const payRow = paymentStatsRes.rows[0] || {};
      return res.json({
        kpis: {
          totalRegisteredUsers: Number(usersCountRes.rows[0]?.cnt || 0),
          verifiedParticipants: Number(entriesCountRes.rows[0]?.verified_participants || 0),
          totalEntries: Number(entriesCountRes.rows[0]?.total_entries || 0),
          pendingPayments: Number(payRow.pending_payments || 0),
          rejectedPayments: Number(payRow.rejected_payments || 0),
          verifiedPayments: Number(payRow.verified_payments || 0),
          totalVerifiedRevenueEtb: Number(payRow.total_verified_revenue || 0),
          ownerDeductionEtb: Math.round(totalOwnerDeductionEtb * 100) / 100,
          availablePrizePoolEtb: Math.round(totalAvailablePrizePoolEtb * 100) / 100,
          totalWinners: Number(winnersCountRes.rows[0]?.cnt || 0),
        },
        compliance: complianceRes,
        lastBackup: lastBackupRes.rows[0] || null,
        platformConfig: settingsRes.rows[0]?.value_json || {},
        recentEvents: recentEventsRes.rows,
        recentTransactions: recentTxRes.rows,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load admin dashboard." });
    }
  });

  // Users CRUD
  app.get("/api/admin/users", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const usersRes = await getPool().query(
        `
        SELECT u.id, u.full_name, u.email, u.phone, u.department, u.role, u.status, u.created_at,
          (SELECT COUNT(*)::int FROM lucky_draw.entries e WHERE e.user_id = u.id) AS entries_count,
          (SELECT COUNT(*)::int FROM lucky_draw.winners w WHERE w.user_id = u.id) AS wins_count
        FROM lucky_draw.users u
        ORDER BY u.created_at DESC
        `
      );
      return res.json({ users: usersRes.rows });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to list users." });
    }
  });

  app.post("/api/admin/users", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const { fullName, email, phone, department, password } = req.body || {};
      const cleanName = String(fullName || "").trim();
      const normPhone = normalizePhone(phone || "");
      const cleanEmail = email ? String(email).trim().toLowerCase() : null;
      if (cleanName.length < 2 || normPhone.length < 9 || !password || String(password).length < 8) {
        return res.status(400).json({ error: "Name, valid phone, and password (min 8 chars) are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const created = await withTransaction(async (client) => {
        const dup = await client.query(
          `SELECT id FROM lucky_draw.users WHERE phone = $1 OR ($2::text IS NOT NULL AND email = $2) LIMIT 1`,
          [normPhone, cleanEmail]
        );
        if (dup.rows.length > 0) throw Object.assign(new Error("Phone or email already registered."), { status: 409 });

        const ins = await client.query(
          `
          INSERT INTO lucky_draw.users (full_name, email, phone, department, password_hash, role, status)
          VALUES ($1, $2, $3, $4, $5, 'staff', 'active')
          RETURNING id, full_name, email, phone, department, role, status, created_at
          `,
          [cleanName, cleanEmail, normPhone, String(department || "").trim(), hashPassword(String(password))]
        );
        await writeAuditLog(
          {
            actor: { userId: req.authUser!.id, name: req.authUser!.fullName, role: "super_admin", ip },
            action: "STAFF_CREATED_BY_ADMIN",
            entityType: "user",
            entityId: ins.rows[0].id,
            after: { fullName: cleanName, phone: normPhone, email: cleanEmail },
          },
          client
        );
        return ins.rows[0];
      });
      return res.status(201).json({ user: created });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to create staff user." });
    }
  });

  app.patch("/api/admin/users/:id", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const targetId = String(req.params.id || "");
      const { status, fullName, department, newPassword } = req.body || {};
      const ip = getClientIp(req.headers, req.socket.remoteAddress);

      const updated = await withTransaction(async (client) => {
        const curRes = await client.query(`SELECT * FROM lucky_draw.users WHERE id = $1 FOR UPDATE`, [targetId]);
        const cur = curRes.rows[0];
        if (!cur) throw Object.assign(new Error("User not found."), { status: 404 });
        if (cur.role === "super_admin" && status === "suspended") {
          throw Object.assign(new Error("Super Admin account cannot be suspended."), { status: 400 });
        }

        const nextStatus = status === "suspended" ? "suspended" : status === "active" ? "active" : cur.status;
        const nextName = fullName ? String(fullName).trim() : cur.full_name;
        const nextDept = department !== undefined ? String(department).trim() : cur.department;
        const nextHash = newPassword && String(newPassword).length >= 8 ? hashPassword(String(newPassword)) : cur.password_hash;

        const upd = await client.query(
          `
          UPDATE lucky_draw.users
          SET status = $1, full_name = $2, department = $3, password_hash = $4, updated_at = NOW()
          WHERE id = $5
          RETURNING id, full_name, email, phone, department, role, status, created_at
          `,
          [nextStatus, nextName, nextDept, nextHash, targetId]
        );

        if (nextStatus === "suspended" || (newPassword && String(newPassword).length >= 8)) {
          await client.query(`UPDATE lucky_draw.sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [targetId]);
        }

        await writeAuditLog(
          {
            actor: { userId: req.authUser!.id, name: req.authUser!.fullName, role: "super_admin", ip },
            action: "USER_UPDATED_BY_ADMIN",
            entityType: "user",
            entityId: targetId,
            before: { status: cur.status, fullName: cur.full_name, department: cur.department },
            after: { status: nextStatus, fullName: nextName, department: nextDept, passwordChanged: Boolean(newPassword) },
          },
          client
        );

        return upd.rows[0];
      });

      return res.json({ user: updated });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to update user." });
    }
  });

  // Regulatory Compliance Management
  app.get("/api/admin/compliance", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const rows = await getPool().query(`SELECT * FROM lucky_draw.compliance_records ORDER BY created_at DESC`);
      const active = await hasActiveComplianceApproval();
      return res.json({ active, records: rows.rows });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load compliance records." });
    }
  });

  app.post("/api/admin/compliance", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const { authorityName, permitNumber, issuedDate, expiryDate, documentReference, notes, approveNow } = req.body || {};
      if (!authorityName || !permitNumber || !issuedDate) {
        return res.status(400).json({ error: "Regulatory authority name, permit number, and issued date are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const record = await withTransaction(async (client) => {
        if (approveNow) {
          await client.query(`UPDATE lucky_draw.compliance_records SET is_approved = FALSE, revoked_at = NOW() WHERE is_approved = TRUE`);
        }
        const ins = await client.query(
          `
          INSERT INTO lucky_draw.compliance_records (
            authority_name, permit_number, issued_date, expiry_date, document_reference, notes,
            is_approved, approved_by, approved_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING *
          `,
          [
            String(authorityName).trim(),
            String(permitNumber).trim(),
            issuedDate,
            expiryDate || null,
            String(documentReference || "").trim(),
            String(notes || "").trim(),
            Boolean(approveNow),
            approveNow ? user.id : null,
            approveNow ? new Date() : null,
          ]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: approveNow ? "COMPLIANCE_APPROVED" : "COMPLIANCE_RECORDED",
            entityType: "compliance_record",
            entityId: ins.rows[0].id,
            after: ins.rows[0],
          },
          client
        );
        return ins.rows[0];
      });
      return res.status(201).json({ record });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to save compliance record." });
    }
  });

  app.post("/api/admin/compliance/:id/revoke", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const id = String(req.params.id || "");
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      await withTransaction(async (client) => {
        const upd = await client.query(
          `UPDATE lucky_draw.compliance_records SET is_approved = FALSE, revoked_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`,
          [id]
        );
        if (!upd.rows[0]) throw Object.assign(new Error("Compliance record not found."), { status: 404 });
        await writeAuditLog(
          {
            actor: { userId: req.authUser!.id, name: req.authUser!.fullName, role: "super_admin", ip },
            action: "COMPLIANCE_REVOKED",
            entityType: "compliance_record",
            entityId: id,
            after: upd.rows[0],
          },
          client
        );
      });
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to revoke compliance." });
    }
  });

  // App Settings + Telegram Test
  app.get("/api/admin/settings", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const sRes = await getPool().query(`SELECT value_json, updated_at FROM lucky_draw.app_settings WHERE key = 'platform_config'`);
      const env = getEnvConfig();
      return res.json({
        settings: sRes.rows[0]?.value_json || {},
        updatedAt: sRes.rows[0]?.updated_at || null,
        envStatus: {
          verifyEtApiKeySet: Boolean(env.verifyEtApiKey),
          verifyEtWebhookSecretSet: Boolean(env.verifyEtWebhookSecret),
          telegramBotSet: Boolean(env.telegramBotToken && env.telegramChatId),
          backupKeySet: Boolean(env.backupEncryptionKey),
          firebaseAdminSet: Boolean(env.firebaseProjectId && env.firebaseClientEmail && env.firebasePrivateKey),
          cronSecretSet: Boolean(env.cronSecret),
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load settings." });
    }
  });

  app.put("/api/admin/settings", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const { accountHolder, phoneNumber, defaultEntryPriceEtb, allowStaffSelfSignup, demoModeEnabled, instructions } = req.body || {};
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const nextVal = {
        provider: "Telebirr",
        accountHolder: String(accountHolder || "Zewdneh").trim(),
        phoneNumber: normalizePhone(phoneNumber || "0988286610"),
        defaultEntryPriceEtb: Math.max(1, Number(defaultEntryPriceEtb || 20)),
        allowStaffSelfSignup: allowStaffSelfSignup !== false,
        demoModeEnabled: demoModeEnabled !== false,
        backupSchedule: "0 2 * * *",
        instructions: String(instructions || "").trim(),
      };

      await withTransaction(async (client) => {
        const prev = await client.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`);
        await client.query(
          `
          INSERT INTO lucky_draw.app_settings (key, value_json, updated_by, updated_at)
          VALUES ('platform_config', $1::jsonb, $2, NOW())
          ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = NOW()
          `,
          [JSON.stringify(nextVal), user.id]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: "SETTINGS_UPDATED",
            entityType: "app_settings",
            entityId: "platform_config",
            before: prev.rows[0]?.value_json || null,
            after: nextVal,
          },
          client
        );
      });

      return res.json({ settings: nextVal });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to update settings." });
    }
  });

  app.post("/api/admin/telegram/test", requireAuth, requireSuperAdmin, async (req, res) => {
    const result = await sendTelegramAlert(
      `✅ [DIGAF STAFF LUCKY DRAW — TEST ALERT]\nSuper Admin ${req.authUser!.fullName} verified Telegram alert connectivity at ${new Date().toISOString()}.`
    );
    if (!result.sent) {
      return res.status(400).json({ error: result.error || "Failed to send Telegram test message." });
    }
    return res.json({ ok: true, message: "Test alert sent to Telegram." });
  });

  // Events, Prizes, Financials & Draw Execution
  app.get("/api/admin/events", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const eventsRes = await p.query(`SELECT * FROM lucky_draw.events ORDER BY created_at DESC`);
      const detailed = [];
      for (const ev of eventsRes.rows) {
        const financials = await loadEventFinancials(ev.id);
        const winnersRes = await p.query(
          `SELECT * FROM lucky_draw.winners WHERE event_id = $1 ORDER BY rank ASC`,
          [ev.id]
        );
        detailed.push({
          ...ev,
          entry_price_etb: Number(ev.entry_price_etb),
          owner_deduction_pct: Number(ev.owner_deduction_pct),
          financials,
          winners: winnersRes.rows,
        });
      }
      return res.json({ events: detailed });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to list events." });
    }
  });

  app.post("/api/admin/events", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const {
        title,
        description,
        mode,
        status,
        participationDeadline,
        entryPriceEtb,
        maxWinners,
        ownerDeductionPct,
        allowRepeatWinners,
        prizes,
      } = req.body || {};

      if (!title || !participationDeadline) {
        return res.status(400).json({ error: "Event title and participation deadline are required." });
      }
      const evMode = mode === "paid" ? "paid" : "demo";
      const evStatus = ["draft", "open", "closed"].includes(status) ? status : "draft";
      const numWinners = Math.min(3, Math.max(1, Number(maxWinners || 3)));
      const deduction = Math.min(100, Math.max(0, Number(ownerDeductionPct ?? 10)));
      const price = Math.max(0, Number(entryPriceEtb ?? 20));
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const created = await withTransaction(async (client) => {
        let complianceId: string | null = null;
        if (evMode === "paid") {
          const comp = await client.query(
            `
            SELECT id FROM lucky_draw.compliance_records
            WHERE is_approved = TRUE AND revoked_at IS NULL
              AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
            ORDER BY approved_at DESC NULLS LAST LIMIT 1
            `
          );
          if (evStatus === "open" && comp.rows.length === 0) {
            throw Object.assign(
              new Error("Paid events cannot be opened without an approved Ethiopian regulatory compliance record. Create it as Draft or use Free Demo Mode."),
              { status: 403 }
            );
          }
          complianceId = comp.rows[0]?.id || null;
        }

        const evRes = await client.query(
          `
          INSERT INTO lucky_draw.events (
            title, description, mode, status, participation_deadline, entry_price_etb,
            max_winners, owner_deduction_pct, allow_repeat_winners, compliance_record_id, created_by
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING *
          `,
          [
            String(title).trim(),
            String(description || "").trim(),
            evMode,
            evStatus,
            new Date(participationDeadline).toISOString(),
            price,
            numWinners,
            deduction,
            Boolean(allowRepeatWinners),
            complianceId,
            user.id,
          ]
        );
        const ev = evRes.rows[0];

        const prizeList: PrizeInput[] = Array.isArray(prizes) ? prizes : [];
        for (const pItem of prizeList.slice(0, numWinners)) {
          const rank = Math.min(3, Math.max(1, Number(pItem.rank || 1)));
          await client.query(
            `
            INSERT INTO lucky_draw.event_prizes (
              event_id, rank, title, prize_type, allocation_mode, fixed_amount_etb, percentage_share, notes
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            `,
            [
              ev.id,
              rank,
              String(pItem.title || `Prize #${rank}`).trim(),
              String(pItem.prizeType || "Cash prize").trim(),
              pItem.allocationMode === "percentage" ? "percentage" : "fixed",
              Math.max(0, Number(pItem.fixedAmountEtb || 0)),
              Math.min(100, Math.max(0, Number(pItem.percentageShare || 0))),
              String(pItem.notes || "").trim(),
            ]
          );
        }

        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: "EVENT_CREATED",
            entityType: "event",
            entityId: ev.id,
            after: { title: ev.title, mode: evMode, status: evStatus, maxWinners: numWinners, deduction },
          },
          client
        );

        return ev;
      });

      const financials = await loadEventFinancials(created.id);
      return res.status(201).json({ event: created, financials });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to create event." });
    }
  });

  app.patch("/api/admin/events/:id", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const {
        title,
        description,
        status,
        participationDeadline,
        entryPriceEtb,
        maxWinners,
        ownerDeductionPct,
        deductionChangeReason,
        allowRepeatWinners,
        prizes,
      } = req.body || {};
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const updated = await withTransaction(async (client) => {
        const curRes = await client.query(`SELECT * FROM lucky_draw.events WHERE id = $1 FOR UPDATE`, [eventId]);
        const cur = curRes.rows[0];
        if (!cur) throw Object.assign(new Error("Event not found."), { status: 404 });
        if (cur.status === "drawn") {
          throw Object.assign(new Error("Finalized/drawn events are locked and cannot be modified silently."), { status: 409 });
        }

        const nextStatus = ["draft", "open", "closed", "cancelled"].includes(status) ? status : cur.status;
        if (cur.mode === "paid" && nextStatus === "open") {
          const comp = await client.query(
            `
            SELECT id FROM lucky_draw.compliance_records
            WHERE is_approved = TRUE AND revoked_at IS NULL
              AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
            LIMIT 1
            `
          );
          if (comp.rows.length === 0) {
            throw Object.assign(
              new Error("Regulatory Compliance Lock: Approve Ethiopian regulatory authorization before opening a Paid event."),
              { status: 403 }
            );
          }
        }

        const prevPct = Number(cur.owner_deduction_pct);
        const nextPct =
          ownerDeductionPct !== undefined ? Math.min(100, Math.max(0, Number(ownerDeductionPct))) : prevPct;

        if (Math.abs(nextPct - prevPct) > 0.001) {
          await client.query(
            `
            INSERT INTO lucky_draw.financial_adjustments (
              event_id, previous_deduction_pct, new_deduction_pct, reason, adjusted_by
            )
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
              eventId,
              prevPct,
              nextPct,
              String(deductionChangeReason || "Super Admin deduction adjustment prior to draw finalization").trim(),
              user.id,
            ]
          );
        }

        const nextMaxWinners = maxWinners !== undefined ? Math.min(3, Math.max(1, Number(maxWinners))) : cur.max_winners;
        const upd = await client.query(
          `
          UPDATE lucky_draw.events
          SET title = $1,
              description = $2,
              status = $3,
              participation_deadline = $4,
              entry_price_etb = $5,
              max_winners = $6,
              owner_deduction_pct = $7,
              allow_repeat_winners = $8,
              updated_at = NOW()
          WHERE id = $9
          RETURNING *
          `,
          [
            title !== undefined ? String(title).trim() : cur.title,
            description !== undefined ? String(description).trim() : cur.description,
            nextStatus,
            participationDeadline ? new Date(participationDeadline).toISOString() : cur.participation_deadline,
            entryPriceEtb !== undefined ? Math.max(0, Number(entryPriceEtb)) : cur.entry_price_etb,
            nextMaxWinners,
            nextPct,
            allowRepeatWinners !== undefined ? Boolean(allowRepeatWinners) : cur.allow_repeat_winners,
            eventId,
          ]
        );

        if (Array.isArray(prizes)) {
          await client.query(`DELETE FROM lucky_draw.event_prizes WHERE event_id = $1`, [eventId]);
          for (const pItem of (prizes as PrizeInput[]).slice(0, nextMaxWinners)) {
            const rank = Math.min(3, Math.max(1, Number(pItem.rank || 1)));
            await client.query(
              `
              INSERT INTO lucky_draw.event_prizes (
                event_id, rank, title, prize_type, allocation_mode, fixed_amount_etb, percentage_share, notes
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
              `,
              [
                eventId,
                rank,
                String(pItem.title || `Prize #${rank}`).trim(),
                String(pItem.prizeType || "Cash prize").trim(),
                pItem.allocationMode === "percentage" ? "percentage" : "fixed",
                Math.max(0, Number(pItem.fixedAmountEtb || 0)),
                Math.min(100, Math.max(0, Number(pItem.percentageShare || 0))),
                String(pItem.notes || "").trim(),
              ]
            );
          }
        }

        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: "EVENT_UPDATED",
            entityType: "event",
            entityId: eventId,
            before: { status: cur.status, ownerDeductionPct: prevPct },
            after: { status: nextStatus, ownerDeductionPct: nextPct },
          },
          client
        );

        return upd.rows[0];
      });

      const financials = await loadEventFinancials(eventId);
      return res.json({ event: updated, financials });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to update event." });
    }
  });

  app.post("/api/admin/events/:id/seed-demo-participants", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const customNames: string[] = Array.isArray(req.body?.names) && req.body.names.length > 0
        ? req.body.names.map((n: unknown) => String(n).trim()).filter(Boolean)
        : [
            "Abebe Kebede",
            "Tigist Alemu",
            "Dawit Tadesse",
            "Hanna Bekele",
            "Yohannes Tesfaye",
            "Selamawit Girma",
            "Mekdes Haile",
            "Samuel Getachew",
            "Rahel Demissie",
            "Bereket Assefa",
          ];
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser!;

      const added = await withTransaction(async (client) => {
        const evRes = await client.query(`SELECT * FROM lucky_draw.events WHERE id = $1 FOR UPDATE`, [eventId]);
        const ev = evRes.rows[0];
        if (!ev) throw Object.assign(new Error("Event not found."), { status: 404 });
        if (ev.mode !== "demo") {
          throw Object.assign(new Error("Sample participants can only be added to Demonstration Mode events."), { status: 400 });
        }
        if (ev.status === "drawn") {
          throw Object.assign(new Error("Event is already drawn."), { status: 400 });
        }

        const inserted: any[] = [];
        for (const name of customNames.slice(0, 30)) {
          const entryCode = `DEMO-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
          const row = await client.query(
            `
            INSERT INTO lucky_draw.entries (event_id, user_id, payment_id, entry_code, participant_name, is_demo)
            VALUES ($1, $2, NULL, $3, $4, TRUE)
            RETURNING *
            `,
            [eventId, user.id, entryCode, name]
          );
          inserted.push(row.rows[0]);
        }

        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: "DEMO_PARTICIPANTS_SEEDED",
            entityType: "event",
            entityId: eventId,
            after: { count: inserted.length },
          },
          client
        );
        return inserted;
      });

      return res.status(201).json({ count: added.length, entries: added });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to add demo participants." });
    }
  });

  app.post("/api/admin/events/:id/draw", requireAuth, requireSuperAdmin, rateLimitMiddleware("execute_draw", 10, 60_000), async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const presentationMode = req.body?.presentationMode === "rolling" ? "rolling" : "wheel";
      const ip = getClientIp(req.headers, req.socket.remoteAddress);

      const drawResult = await executeSecureLotteryDraw({
        eventId,
        presentationMode,
        actorUserId: req.authUser!.id,
        actorName: req.authUser!.fullName,
        ip,
      });

      return res.json({ draw: drawResult });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to execute draw." });
    }
  });

  app.get("/api/admin/events/:id/draw-stage", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const eventId = String(req.params.id || "");
      const p = getPool();
      const evRes = await p.query(`SELECT * FROM lucky_draw.events WHERE id = $1 LIMIT 1`, [eventId]);
      const ev = evRes.rows[0];
      if (!ev) return res.status(404).json({ error: "Event not found." });

      const entriesRes = await p.query(
        `
        SELECT e.id AS entry_id, e.entry_code, e.participant_name, e.is_demo
        FROM lucky_draw.entries e
        LEFT JOIN lucky_draw.payments pay ON pay.id = e.payment_id
        WHERE e.event_id = $1
          AND (($2 = 'demo' AND e.is_demo = TRUE) OR ($2 = 'paid' AND e.is_demo = FALSE AND pay.status = 'verified'))
        ORDER BY e.created_at ASC, e.id ASC
        `,
        [eventId, ev.mode]
      );

      const execRes = await p.query(
        `SELECT * FROM lucky_draw.draw_executions WHERE event_id = $1 ORDER BY executed_at DESC LIMIT 1`,
        [eventId]
      );
      const winnersRes = await p.query(
        `SELECT * FROM lucky_draw.winners WHERE event_id = $1 ORDER BY rank ASC`,
        [eventId]
      );
      const financials = await loadEventFinancials(eventId);

      return res.json({
        event: ev,
        financials,
        participants: entriesRes.rows.map((r) => ({
          entryId: r.entry_id,
          entryCode: r.entry_code,
          participantName: r.participant_name,
        })),
        execution: execRes.rows[0] || null,
        winners: winnersRes.rows.map((w) => ({
          rank: Number(w.rank),
          entryId: w.entry_id,
          entryCode: w.entry_code,
          userId: w.user_id,
          participantName: w.participant_name,
          prizeTitle: w.prize_title,
          prizeType: w.prize_type,
          awardedAmountEtb: Number(w.awarded_amount_etb),
        })),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load draw stage." });
    }
  });

  // Payments, Reports & Audit Logs
  app.get("/api/admin/payments", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const rows = await getPool().query(
        `
        SELECT pay.*, u.full_name AS user_name, u.phone AS user_phone, e.title AS event_title, e.mode AS event_mode
        FROM lucky_draw.payments pay
        JOIN lucky_draw.users u ON u.id = pay.user_id
        JOIN lucky_draw.events e ON e.id = pay.event_id
        ORDER BY pay.created_at DESC
        LIMIT 500
        `
      );
      return res.json({ payments: rows.rows });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to list payments." });
    }
  });

  app.get("/api/admin/reports", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const [participantsRes, paymentsRes, winnersRes, eventsRes, adjustmentsRes] = await Promise.all([
        p.query(`
          SELECT en.id, en.entry_code, en.participant_name, en.is_demo, en.created_at,
                 u.phone, u.email, u.department, e.title AS event_title, e.mode AS event_mode,
                 pay.transaction_number, pay.verified_amount_etb, pay.status AS payment_status
          FROM lucky_draw.entries en
          JOIN lucky_draw.users u ON u.id = en.user_id
          JOIN lucky_draw.events e ON e.id = en.event_id
          LEFT JOIN lucky_draw.payments pay ON pay.id = en.payment_id
          ORDER BY en.created_at DESC
        `),
        p.query(`
          SELECT pay.*, u.full_name AS user_name, u.phone AS user_phone, e.title AS event_title
          FROM lucky_draw.payments pay
          JOIN lucky_draw.users u ON u.id = pay.user_id
          JOIN lucky_draw.events e ON e.id = pay.event_id
          ORDER BY pay.created_at DESC
        `),
        p.query(`
          SELECT w.*, e.title AS event_title, e.mode AS event_mode, u.phone AS winner_phone, u.department
          FROM lucky_draw.winners w
          JOIN lucky_draw.events e ON e.id = w.event_id
          JOIN lucky_draw.users u ON u.id = w.user_id
          ORDER BY w.announced_at DESC, w.rank ASC
        `),
        p.query(`SELECT * FROM lucky_draw.events ORDER BY created_at DESC`),
        p.query(`
          SELECT fa.*, e.title AS event_title, u.full_name AS adjusted_by_name
          FROM lucky_draw.financial_adjustments fa
          JOIN lucky_draw.events e ON e.id = fa.event_id
          JOIN lucky_draw.users u ON u.id = fa.adjusted_by
          ORDER BY fa.created_at DESC
        `),
      ]);

      const financialsByEvent = [];
      for (const ev of eventsRes.rows) {
        financialsByEvent.push({
          eventTitle: ev.title,
          ...(await loadEventFinancials(ev.id)),
        });
      }

      return res.json({
        participants: participantsRes.rows,
        payments: paymentsRes.rows,
        winners: winnersRes.rows,
        events: eventsRes.rows,
        financials: financialsByEvent,
        adjustments: adjustmentsRes.rows,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to generate reports." });
    }
  });

  app.get("/api/admin/audit-logs", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const rows = await getPool().query(`SELECT * FROM lucky_draw.audit_logs ORDER BY created_at DESC LIMIT 300`);
      return res.json({ logs: rows.rows });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load audit logs." });
    }
  });

  // Backups & Monitoring
  app.get("/api/admin/backups", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const runsRes = await p.query(`SELECT * FROM lucky_draw.backup_runs ORDER BY started_at DESC LIMIT 30`);
      const tableCounts = await p.query(`
        SELECT
          (SELECT COUNT(*)::int FROM lucky_draw.users) AS users,
          (SELECT COUNT(*)::int FROM lucky_draw.events) AS events,
          (SELECT COUNT(*)::int FROM lucky_draw.payments) AS payments,
          (SELECT COUNT(*)::int FROM lucky_draw.entries) AS entries,
          (SELECT COUNT(*)::int FROM lucky_draw.winners) AS winners,
          (SELECT COUNT(*)::int FROM lucky_draw.audit_logs) AS audit_logs
      `);
      const env = getEnvConfig();
      return res.json({
        runs: runsRes.rows,
        tableCounts: tableCounts.rows[0] || {},
        firebaseConfigured: Boolean(env.firebaseProjectId && env.firebaseClientEmail && env.firebasePrivateKey),
        encryptionConfigured: Boolean(env.backupEncryptionKey),
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to load backup monitoring." });
    }
  });

  app.post("/api/admin/backups/run", requireAuth, requireSuperAdmin, async (req, res) => {
    const result = await runEncryptedFirebaseBackup({
      triggerType: "manual",
      actorUserId: req.authUser!.id,
      actorName: req.authUser!.fullName,
      ip: getClientIp(req.headers, req.socket.remoteAddress),
    });
    if (result.status === "failed") {
      return res.status(500).json({ error: result.errorMessage, run: result });
    }
    return res.json({ run: result });
  });

  app.post("/api/admin/backups/:id/verify", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const backupId = String(req.params.id || "");
      const { manifest, decryptedJson } = await verifyAndDownloadFirebaseBackup(backupId);
      const parsed = JSON.parse(decryptedJson);
      return res.json({
        verified: true,
        backupRunId: backupId,
        sha256Checksum: manifest.sha256Checksum,
        counts: parsed.counts,
        createdAt: manifest.createdAt,
      });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Backup verification failed." });
    }
  });

  app.post("/api/admin/backups/:id/restore", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      if (req.body?.confirmPhrase !== "RESTORE LUCKY DRAW") {
        return res.status(400).json({ error: 'Confirmation phrase "RESTORE LUCKY DRAW" is required.' });
      }
      const backupId = String(req.params.id || "");
      const result = await restoreFromEncryptedFirebaseBackup({
        backupRunId: backupId,
        actorUserId: req.authUser!.id,
        actorName: req.authUser!.fullName,
        ip: getClientIp(req.headers, req.socket.remoteAddress),
      });
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Backup restore failed." });
    }
  });
}
