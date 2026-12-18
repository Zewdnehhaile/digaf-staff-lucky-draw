// server/vercelEntry.ts
import "dotenv/config";

// server/app.ts
import express from "express";

// server/config.ts
import crypto from "node:crypto";
var ephemeralJwtSecret = crypto.randomBytes(32).toString("hex");
var ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");
function getEnvConfig() {
  const databaseUrl = (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
  const jwtSecret = (process.env.JWT_SECRET || process.env.SESSION_SECRET || "").trim() || ephemeralJwtSecret;
  const sessionSecret = (process.env.SESSION_SECRET || process.env.JWT_SECRET || "").trim() || ephemeralSessionSecret;
  return {
    nodeEnv: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT || 3e3),
    appUrl: (process.env.APP_URL || process.env.VERCEL_URL || "http://localhost:3000").trim(),
    databaseUrl,
    jwtSecret,
    sessionSecret,
    hasConfiguredJwtSecret: Boolean((process.env.JWT_SECRET || process.env.SESSION_SECRET || "").trim()),
    superAdminBootstrapKey: (process.env.SUPER_ADMIN_BOOTSTRAP_KEY || "").trim(),
    verifyEtApiKey: (process.env.VERIFY_ET_API_KEY || "").trim(),
    verifyEtWebhookSecret: (process.env.VERIFY_ET_WEBHOOK_SECRET || "").trim(),
    verifyEtBaseUrl: "https://verify.et",
    telebirrAccountHolder: (process.env.TELEBIRR_ACCOUNT_HOLDER || "Zewdneh").trim(),
    telebirrAccountPhone: (process.env.TELEBIRR_ACCOUNT_PHONE || "0988286610").trim(),
    defaultEntryPriceEtb: Number(process.env.ENTRY_PRICE_ETB || 20) || 20,
    backupEncryptionKey: (process.env.BACKUP_ENCRYPTION_KEY || "").trim(),
    firebaseProjectId: (process.env.FIREBASE_PROJECT_ID || "").trim(),
    firebaseDatabaseId: (process.env.FIREBASE_DATABASE_ID || "(default)").trim(),
    firebaseClientEmail: (process.env.FIREBASE_CLIENT_EMAIL || "").trim(),
    firebasePrivateKey: (process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim(),
    firebaseStorageBucket: (process.env.FIREBASE_STORAGE_BUCKET || "").trim(),
    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
    telegramChatId: (process.env.TELEGRAM_CHAT_ID || "").trim(),
    cronSecret: (process.env.CRON_SECRET || "").trim()
  };
}
function normalizePhone(raw) {
  const digits = String(raw || "").trim().replace(/[\s\-+()]/g, "");
  if (!digits) return "";
  if (digits.startsWith("251") && digits.length >= 12) return "0" + digits.slice(3);
  if (digits.length === 9 && digits.startsWith("9")) return "0" + digits;
  return digits;
}
function getClientIp(headers, fallback) {
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim().slice(0, 64);
  }
  return (fallback || "unknown").slice(0, 64);
}

// server/auth.ts
import crypto2 from "node:crypto";

// server/db.ts
import pg from "pg";
var { Pool } = pg;
var pool = null;
var schemaInitPromise = null;
function isDatabaseConfigured() {
  return Boolean(getEnvConfig().databaseUrl);
}
function getPool() {
  const { databaseUrl, nodeEnv } = getEnvConfig();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured. Please add your Neon PostgreSQL connection string.");
  }
  if (!pool) {
    let cleanUrl = databaseUrl;
    try {
      const parsed = new URL(databaseUrl);
      if (parsed.searchParams.has("channel_binding")) {
        parsed.searchParams.delete("channel_binding");
        cleanUrl = parsed.toString();
      }
    } catch {
    }
    const useSsl = cleanUrl.includes("neon.tech") || cleanUrl.includes("sslmode=require") || nodeEnv === "production";
    pool = new Pool({
      connectionString: cleanUrl,
      max: 8,
      idleTimeoutMillis: 15e3,
      connectionTimeoutMillis: 7e3,
      ...useSsl ? { ssl: { rejectUnauthorized: false } } : {}
    });
    pool.on("error", (err) => {
      console.error("[Neon Pool Error]", err?.message || err);
    });
  }
  return pool;
}
async function ensureLuckyDrawSchema() {
  if (!isDatabaseConfigured()) {
    throw new Error("DATABASE_URL is not configured.");
  }
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      const p = getPool();
      await p.query(`CREATE SCHEMA IF NOT EXISTS lucky_draw;`);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.users (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          full_name TEXT NOT NULL,
          email TEXT UNIQUE,
          phone TEXT UNIQUE NOT NULL,
          department TEXT DEFAULT '',
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('super_admin', 'staff')),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_ld_single_super_admin
        ON lucky_draw.users (role) WHERE role = 'super_admin';
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.sessions (
          jti TEXT PRIMARY KEY,
          user_id UUID NOT NULL REFERENCES lucky_draw.users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          revoked_at TIMESTAMPTZ,
          ip_address TEXT DEFAULT '',
          user_agent TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_ld_sessions_user ON lucky_draw.sessions(user_id);
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.password_reset_tokens (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES lucky_draw.users(id) ON DELETE CASCADE,
          code_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          used_at TIMESTAMPTZ,
          requested_ip TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.compliance_records (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          authority_name TEXT NOT NULL,
          permit_number TEXT NOT NULL,
          issued_date DATE NOT NULL,
          expiry_date DATE,
          document_reference TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          is_approved BOOLEAN NOT NULL DEFAULT FALSE,
          approved_by UUID REFERENCES lucky_draw.users(id),
          approved_at TIMESTAMPTZ,
          revoked_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.app_settings (
          key TEXT PRIMARY KEY,
          value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_by UUID REFERENCES lucky_draw.users(id),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.events (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL CHECK (mode IN ('demo', 'paid')),
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed', 'drawn', 'cancelled')),
          participation_deadline TIMESTAMPTZ NOT NULL,
          entry_price_etb NUMERIC(12,2) NOT NULL DEFAULT 20.00 CHECK (entry_price_etb >= 0),
          max_winners INT NOT NULL DEFAULT 3 CHECK (max_winners BETWEEN 1 AND 3),
          owner_deduction_pct NUMERIC(5,2) NOT NULL DEFAULT 10.00 CHECK (owner_deduction_pct >= 0 AND owner_deduction_pct <= 100),
          allow_repeat_winners BOOLEAN NOT NULL DEFAULT FALSE,
          compliance_record_id UUID REFERENCES lucky_draw.compliance_records(id),
          created_by UUID REFERENCES lucky_draw.users(id),
          finalized_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.event_prizes (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE CASCADE,
          rank INT NOT NULL CHECK (rank BETWEEN 1 AND 3),
          title TEXT NOT NULL,
          prize_type TEXT NOT NULL,
          allocation_mode TEXT NOT NULL CHECK (allocation_mode IN ('fixed', 'percentage')),
          fixed_amount_etb NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (fixed_amount_etb >= 0),
          percentage_share NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (percentage_share >= 0 AND percentage_share <= 100),
          notes TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (event_id, rank)
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.payments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE RESTRICT,
          user_id UUID NOT NULL REFERENCES lucky_draw.users(id) ON DELETE RESTRICT,
          provider TEXT NOT NULL DEFAULT 'telebirr' CHECK (provider = 'telebirr'),
          transaction_number TEXT NOT NULL UNIQUE,
          expected_amount_etb NUMERIC(12,2) NOT NULL CHECK (expected_amount_etb > 0),
          verified_amount_etb NUMERIC(12,2),
          currency TEXT NOT NULL DEFAULT 'ETB',
          payer_info TEXT DEFAULT '',
          recipient_info TEXT DEFAULT '',
          verify_request_id TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed', 'not_found', 'rejected')),
          attempts INT NOT NULL DEFAULT 1,
          failure_reason TEXT DEFAULT '',
          raw_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          verified_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_ld_payments_event ON lucky_draw.payments(event_id, status);
        CREATE INDEX IF NOT EXISTS idx_ld_payments_user ON lucky_draw.payments(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ld_payments_req ON lucky_draw.payments(verify_request_id);
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.verify_webhook_events (
          event_id TEXT PRIMARY KEY,
          event_type TEXT NOT NULL,
          signature_valid BOOLEAN NOT NULL,
          payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.entries (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE CASCADE,
          user_id UUID NOT NULL REFERENCES lucky_draw.users(id) ON DELETE RESTRICT,
          payment_id UUID UNIQUE REFERENCES lucky_draw.payments(id) ON DELETE RESTRICT,
          entry_code TEXT NOT NULL UNIQUE,
          participant_name TEXT NOT NULL,
          is_demo BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT chk_ld_entry_source CHECK (is_demo = TRUE OR payment_id IS NOT NULL)
        );
        CREATE INDEX IF NOT EXISTS idx_ld_entries_event ON lucky_draw.entries(event_id, created_at ASC);
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.financial_adjustments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE CASCADE,
          previous_deduction_pct NUMERIC(5,2) NOT NULL,
          new_deduction_pct NUMERIC(5,2) NOT NULL,
          reason TEXT NOT NULL,
          adjusted_by UUID NOT NULL REFERENCES lucky_draw.users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.draw_executions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE RESTRICT,
          presentation_mode TEXT NOT NULL CHECK (presentation_mode IN ('wheel', 'rolling')),
          csprng_commit_hash TEXT NOT NULL,
          total_entries INT NOT NULL,
          gross_amount_etb NUMERIC(12,2) NOT NULL,
          owner_deduction_pct NUMERIC(5,2) NOT NULL,
          owner_deduction_etb NUMERIC(12,2) NOT NULL,
          net_prize_pool_etb NUMERIC(12,2) NOT NULL,
          total_allocated_prizes_etb NUMERIC(12,2) NOT NULL,
          remaining_balance_etb NUMERIC(12,2) NOT NULL,
          executed_by UUID NOT NULL REFERENCES lucky_draw.users(id),
          executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.winners (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          draw_execution_id UUID NOT NULL REFERENCES lucky_draw.draw_executions(id) ON DELETE CASCADE,
          event_id UUID NOT NULL REFERENCES lucky_draw.events(id) ON DELETE CASCADE,
          entry_id UUID NOT NULL REFERENCES lucky_draw.entries(id) ON DELETE RESTRICT,
          user_id UUID NOT NULL REFERENCES lucky_draw.users(id) ON DELETE RESTRICT,
          prize_id UUID REFERENCES lucky_draw.event_prizes(id) ON DELETE SET NULL,
          rank INT NOT NULL CHECK (rank BETWEEN 1 AND 3),
          participant_name TEXT NOT NULL,
          entry_code TEXT NOT NULL,
          prize_title TEXT NOT NULL,
          prize_type TEXT NOT NULL,
          awarded_amount_etb NUMERIC(12,2) NOT NULL DEFAULT 0,
          announced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (draw_execution_id, rank)
        );
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.audit_logs (
          id BIGSERIAL PRIMARY KEY,
          actor_user_id UUID REFERENCES lucky_draw.users(id),
          actor_name TEXT NOT NULL DEFAULT 'System',
          actor_role TEXT NOT NULL DEFAULT 'system',
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT DEFAULT '',
          before_json JSONB,
          after_json JSONB,
          ip_address TEXT DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_ld_audit_created ON lucky_draw.audit_logs(created_at DESC);
      `);
      await p.query(`
        CREATE TABLE IF NOT EXISTS lucky_draw.backup_runs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual', 'cron', 'restore_check')),
          status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
          firebase_path TEXT DEFAULT '',
          sha256_checksum TEXT DEFAULT '',
          encrypted_bytes INT NOT NULL DEFAULT 0,
          record_counts_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          alert_sent BOOLEAN NOT NULL DEFAULT FALSE,
          error_message TEXT DEFAULT '',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          completed_at TIMESTAMPTZ
        );
      `);
      const env = getEnvConfig();
      await p.query(
        `
        INSERT INTO lucky_draw.app_settings (key, value_json)
        VALUES ('platform_config', $1::jsonb)
        ON CONFLICT (key) DO NOTHING;
        `,
        [
          JSON.stringify({
            provider: "Telebirr",
            accountHolder: env.telebirrAccountHolder,
            phoneNumber: env.telebirrAccountPhone,
            defaultEntryPriceEtb: env.defaultEntryPriceEtb,
            allowStaffSelfSignup: true,
            demoModeEnabled: true,
            backupSchedule: "0 2 * * *",
            instructions: `Send exact entry fee via Telebirr to ${env.telebirrAccountHolder} (${env.telebirrAccountPhone}), then submit your Telebirr transaction number below.`
          })
        ]
      );
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  await schemaInitPromise;
}
async function withTransaction(fn, isolation = "READ COMMITTED") {
  await ensureLuckyDrawSchema();
  const client = await getPool().connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {
    });
    throw err;
  } finally {
    client.release();
  }
}

// server/audit.ts
async function writeAuditLog(params, client) {
  const executor = client || getPool();
  await executor.query(
    `
    INSERT INTO lucky_draw.audit_logs (
      actor_user_id, actor_name, actor_role, action, entity_type, entity_id, before_json, after_json, ip_address
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
    `,
    [
      params.actor.userId || null,
      params.actor.name || "System",
      params.actor.role || "system",
      params.action,
      params.entityType,
      params.entityId || "",
      params.before !== void 0 ? JSON.stringify(params.before) : null,
      params.after !== void 0 ? JSON.stringify(params.after) : null,
      params.actor.ip || ""
    ]
  );
}
async function sendTelegramAlert(message) {
  const { telegramBotToken, telegramChatId } = getEnvConfig();
  if (!telegramBotToken || !telegramChatId) {
    return { sent: false, error: "TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured." };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${telegramBotToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: telegramChatId,
        text: message,
        disable_web_page_preview: true
      }),
      signal: AbortSignal.timeout(8e3)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
      return { sent: false, error: json.description || `Telegram HTTP ${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err?.message || "Telegram request failed" };
  }
}

// server/rateLimit.ts
var buckets = /* @__PURE__ */ new Map();
function checkRateLimit(key, maxHits, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);
  if (timestamps.length >= maxHits) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1e3));
    buckets.set(key, timestamps);
    return { allowed: false, retryAfterSec };
  }
  timestamps.push(now);
  buckets.set(key, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}
function rateLimitMiddleware(scope, maxHits, windowMs) {
  return (req, res, next) => {
    const ip = getClientIp(req.headers, req.socket.remoteAddress);
    const result = checkRateLimit(`${scope}:${ip}`, maxHits, windowMs);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      return res.status(429).json({
        error: `Too many requests. Please wait ${result.retryAfterSec} seconds and try again.`
      });
    }
    next();
  };
}

// server/auth.ts
var COOKIE_NAME = "digaf_lucky_session";
function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto2.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto2.timingSafeEqual(derived, expected);
}
function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function base64UrlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}
function signSessionToken(payload) {
  const { jwtSecret } = getEnvConfig();
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(crypto2.createHmac("sha256", jwtSecret).update(encoded).digest());
  return `${encoded}.${sig}`;
}
function verifySessionTokenSignature(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const { jwtSecret } = getEnvConfig();
  const expectedSig = base64UrlEncode(crypto2.createHmac("sha256", jwtSecret).update(encoded).digest());
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto2.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(encoded));
    if (!parsed.userId || !parsed.jti || !parsed.expSec || parsed.expSec < Math.floor(Date.now() / 1e3)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function parseCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  const items = cookieHeader.split(";");
  for (const item of items) {
    const idx = item.indexOf("=");
    if (idx === -1) continue;
    const key = item.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(item.slice(idx + 1).trim());
    }
  }
  return null;
}
function setSessionCookie(req, res, token, maxAgeSec) {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSec}`,
    isHttps ? "SameSite=None; Secure; Partitioned" : "SameSite=Lax"
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}
function clearSessionCookie(req, res) {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const attrs = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
    isHttps ? "SameSite=None; Secure; Partitioned" : "SameSite=Lax"
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}
async function resolveAuthenticatedUser(req) {
  const authHeader = req.headers.authorization || "";
  let rawToken = null;
  let viaCookie = false;
  if (authHeader.startsWith("Bearer ")) {
    rawToken = authHeader.slice(7).trim();
  } else {
    rawToken = parseCookie(req.headers.cookie, COOKIE_NAME);
    viaCookie = Boolean(rawToken);
  }
  if (!rawToken) return { user: null, viaCookie: false };
  const verified = verifySessionTokenSignature(rawToken);
  if (!verified) return { user: null, viaCookie };
  if (!isDatabaseConfigured()) return { user: null, viaCookie };
  await ensureLuckyDrawSchema();
  const p = getPool();
  const res = await p.query(
    `
    SELECT u.id, u.full_name, u.email, u.phone, u.department, u.role, u.status, s.jti
    FROM lucky_draw.sessions s
    JOIN lucky_draw.users u ON u.id = s.user_id
    WHERE s.jti = $1
      AND s.revoked_at IS NULL
      AND s.expires_at > NOW()
      AND u.status = 'active'
    LIMIT 1
    `,
    [verified.jti]
  );
  if (!res.rows[0]) return { user: null, viaCookie };
  const r = res.rows[0];
  return {
    viaCookie,
    user: {
      id: r.id,
      fullName: r.full_name,
      email: r.email,
      phone: r.phone,
      department: r.department || "",
      role: r.role,
      status: r.status,
      jti: r.jti
    }
  };
}
async function requireAuth(req, res, next) {
  try {
    const { user, viaCookie } = await resolveAuthenticatedUser(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required. Please sign in." });
    }
    if (viaCookie && !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
      const origin = req.headers.origin;
      const host = req.headers["x-forwarded-host"] || req.headers.host;
      const hasCustomHeader = req.headers["x-requested-with"] === "XMLHttpRequest";
      if (origin && host) {
        try {
          const originHost = new URL(String(origin)).host;
          if (originHost !== String(host) && !hasCustomHeader) {
            return res.status(403).json({ error: "Cross-origin state-changing request rejected." });
          }
        } catch {
          if (!hasCustomHeader) {
            return res.status(403).json({ error: "Invalid request origin." });
          }
        }
      } else if (!hasCustomHeader) {
        return res.status(403).json({ error: "Missing CSRF protection header." });
      }
    }
    req.authUser = user;
    next();
  } catch (err) {
    return res.status(503).json({ error: err?.message || "Authentication service unavailable." });
  }
}
function requireSuperAdmin(req, res, next) {
  if (!req.authUser) {
    return res.status(401).json({ error: "Authentication required." });
  }
  if (req.authUser.role !== "super_admin") {
    return res.status(403).json({ error: "Super Admin privileges required for this action." });
  }
  next();
}
function registerAuthRoutes(app2) {
  app2.get("/api/auth/bootstrap-status", async (_req, res) => {
    if (!isDatabaseConfigured()) {
      return res.json({
        dbConfigured: false,
        needsSuperAdminSetup: true,
        allowStaffSelfSignup: true
      });
    }
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const adminRes = await p.query(`SELECT COUNT(*)::int AS cnt FROM lucky_draw.users WHERE role = 'super_admin'`);
      const settingsRes = await p.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`);
      const cfg = settingsRes.rows[0]?.value_json || {};
      return res.json({
        dbConfigured: true,
        needsSuperAdminSetup: Number(adminRes.rows[0]?.cnt || 0) === 0,
        allowStaffSelfSignup: cfg.allowStaffSelfSignup !== false,
        bootstrapKeyRequired: Boolean(getEnvConfig().superAdminBootstrapKey)
      });
    } catch (err) {
      return res.status(200).json({
        dbConfigured: true,
        dbError: err?.message || "Database connection error",
        needsSuperAdminSetup: false,
        allowStaffSelfSignup: false
      });
    }
  });
  app2.post("/api/auth/claim-super-admin", rateLimitMiddleware("claim_admin", 10, 6e4), async (req, res) => {
    try {
      const { fullName, email, phone, password, bootstrapKey } = req.body || {};
      const env = getEnvConfig();
      if (env.superAdminBootstrapKey && bootstrapKey !== env.superAdminBootstrapKey) {
        return res.status(403).json({ error: "Invalid Super Admin bootstrap key." });
      }
      const normPhone = normalizePhone(phone || "");
      const cleanName = String(fullName || "Zewdneh").trim();
      const cleanEmail = email ? String(email).trim().toLowerCase() : null;
      if (!cleanName || !normPhone || !password || String(password).length < 8) {
        return res.status(400).json({ error: "Name, valid phone number, and a password of at least 8 characters are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const result = await withTransaction(async (client) => {
        const existing = await client.query(`SELECT id FROM lucky_draw.users WHERE role = 'super_admin' LIMIT 1`);
        if (existing.rows.length > 0) {
          throw Object.assign(new Error("Super Admin account has already been claimed."), { status: 409 });
        }
        const pwdHash = hashPassword(String(password));
        const userRes = await client.query(
          `
          INSERT INTO lucky_draw.users (full_name, email, phone, department, password_hash, role, status)
          VALUES ($1, $2, $3, 'Executive', $4, 'super_admin', 'active')
          RETURNING id, full_name, email, phone, department, role, status
          `,
          [cleanName, cleanEmail, normPhone, pwdHash]
        );
        const user = userRes.rows[0];
        const jti = crypto2.randomUUID();
        const maxAgeSec = 7 * 24 * 60 * 60;
        const expiresAt = new Date(Date.now() + maxAgeSec * 1e3);
        await client.query(
          `INSERT INTO lucky_draw.sessions (jti, user_id, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)`,
          [jti, user.id, expiresAt, ip, String(req.headers["user-agent"] || "").slice(0, 200)]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.full_name, role: "super_admin", ip },
            action: "SUPER_ADMIN_CLAIMED",
            entityType: "user",
            entityId: user.id,
            after: { fullName: user.full_name, phone: user.phone, email: user.email }
          },
          client
        );
        return { user, jti, maxAgeSec };
      }, "SERIALIZABLE");
      const token = signSessionToken({
        userId: result.user.id,
        role: "super_admin",
        jti: result.jti,
        expSec: Math.floor(Date.now() / 1e3) + result.maxAgeSec
      });
      setSessionCookie(req, res, token, result.maxAgeSec);
      return res.status(201).json({
        token,
        user: {
          id: result.user.id,
          fullName: result.user.full_name,
          email: result.user.email,
          phone: result.user.phone,
          department: result.user.department,
          role: result.user.role,
          status: result.user.status
        }
      });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to initialize Super Admin account." });
    }
  });
  app2.post("/api/auth/register", rateLimitMiddleware("register", 15, 6e4), async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const settingsRes = await p.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`);
      if (settingsRes.rows[0]?.value_json?.allowStaffSelfSignup === false) {
        return res.status(403).json({ error: "Staff self-registration is currently disabled by Super Admin." });
      }
      const { fullName, email, phone, department, password } = req.body || {};
      const cleanName = String(fullName || "").trim();
      const normPhone = normalizePhone(phone || "");
      const cleanEmail = email ? String(email).trim().toLowerCase() : null;
      const cleanDept = String(department || "").trim();
      if (cleanName.length < 2 || normPhone.length < 9 || !password || String(password).length < 8) {
        return res.status(400).json({ error: "Valid full name, phone number, and password (min 8 chars) are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const result = await withTransaction(async (client) => {
        const dup = await client.query(
          `SELECT id FROM lucky_draw.users WHERE phone = $1 OR ($2::text IS NOT NULL AND email = $2) LIMIT 1`,
          [normPhone, cleanEmail]
        );
        if (dup.rows.length > 0) {
          throw Object.assign(new Error("An account with that phone number or email already exists."), { status: 409 });
        }
        const pwdHash = hashPassword(String(password));
        const userRes = await client.query(
          `
          INSERT INTO lucky_draw.users (full_name, email, phone, department, password_hash, role, status)
          VALUES ($1, $2, $3, $4, $5, 'staff', 'active')
          RETURNING id, full_name, email, phone, department, role, status
          `,
          [cleanName, cleanEmail, normPhone, cleanDept, pwdHash]
        );
        const user = userRes.rows[0];
        const jti = crypto2.randomUUID();
        const maxAgeSec = 7 * 24 * 60 * 60;
        await client.query(
          `INSERT INTO lucky_draw.sessions (jti, user_id, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)`,
          [jti, user.id, new Date(Date.now() + maxAgeSec * 1e3), ip, String(req.headers["user-agent"] || "").slice(0, 200)]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.full_name, role: "staff", ip },
            action: "STAFF_REGISTERED",
            entityType: "user",
            entityId: user.id,
            after: { fullName: user.full_name, phone: user.phone, department: user.department }
          },
          client
        );
        return { user, jti, maxAgeSec };
      });
      const token = signSessionToken({
        userId: result.user.id,
        role: "staff",
        jti: result.jti,
        expSec: Math.floor(Date.now() / 1e3) + result.maxAgeSec
      });
      setSessionCookie(req, res, token, result.maxAgeSec);
      return res.status(201).json({
        token,
        user: {
          id: result.user.id,
          fullName: result.user.full_name,
          email: result.user.email,
          phone: result.user.phone,
          department: result.user.department,
          role: result.user.role,
          status: result.user.status
        }
      });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Registration failed." });
    }
  });
  app2.post("/api/auth/login", rateLimitMiddleware("login", 20, 6e4), async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const { identifier, password } = req.body || {};
      const rawId = String(identifier || "").trim();
      if (!rawId || !password) {
        return res.status(400).json({ error: "Phone/email and password are required." });
      }
      const normPhone = normalizePhone(rawId);
      const emailLower = rawId.toLowerCase();
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      if (!checkRateLimit(`login_id:${normPhone || emailLower}`, 8, 6e4).allowed) {
        return res.status(429).json({ error: "Too many login attempts for this account. Please wait 1 minute." });
      }
      const p = getPool();
      const userRes = await p.query(
        `
        SELECT id, full_name, email, phone, department, password_hash, role, status
        FROM lucky_draw.users
        WHERE phone = $1 OR LOWER(COALESCE(email, '')) = $2
        LIMIT 1
        `,
        [normPhone, emailLower]
      );
      const user = userRes.rows[0];
      if (!user || !verifyPassword(String(password), user.password_hash)) {
        return res.status(401).json({ error: "Invalid credentials." });
      }
      if (user.status !== "active") {
        return res.status(403).json({ error: "This account has been suspended. Contact Zewdneh (Super Admin)." });
      }
      const jti = crypto2.randomUUID();
      const maxAgeSec = 7 * 24 * 60 * 60;
      await p.query(
        `INSERT INTO lucky_draw.sessions (jti, user_id, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)`,
        [jti, user.id, new Date(Date.now() + maxAgeSec * 1e3), ip, String(req.headers["user-agent"] || "").slice(0, 200)]
      );
      await writeAuditLog({
        actor: { userId: user.id, name: user.full_name, role: user.role, ip },
        action: "USER_LOGIN",
        entityType: "session",
        entityId: jti
      });
      const token = signSessionToken({
        userId: user.id,
        role: user.role,
        jti,
        expSec: Math.floor(Date.now() / 1e3) + maxAgeSec
      });
      setSessionCookie(req, res, token, maxAgeSec);
      return res.json({
        token,
        user: {
          id: user.id,
          fullName: user.full_name,
          email: user.email,
          phone: user.phone,
          department: user.department || "",
          role: user.role,
          status: user.status
        }
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Sign-in failed." });
    }
  });
  app2.post("/api/auth/logout", async (req, res) => {
    try {
      const { user } = await resolveAuthenticatedUser(req);
      if (user) {
        await getPool().query(`UPDATE lucky_draw.sessions SET revoked_at = NOW() WHERE jti = $1`, [user.jti]);
        await writeAuditLog({
          actor: { userId: user.id, name: user.fullName, role: user.role, ip: getClientIp(req.headers) },
          action: "USER_LOGOUT",
          entityType: "session",
          entityId: user.jti
        });
      }
    } catch {
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });
  app2.get("/api/auth/me", async (req, res) => {
    try {
      const { user } = await resolveAuthenticatedUser(req);
      if (!user) return res.status(401).json({ error: "Not authenticated" });
      return res.json({ user });
    } catch (err) {
      return res.status(503).json({ error: err?.message || "Session check unavailable" });
    }
  });
  app2.post("/api/auth/password-recovery/request", rateLimitMiddleware("pwd_req", 6, 3e5), async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const identifier = String(req.body?.identifier || "").trim();
      if (!identifier) {
        return res.status(400).json({ error: "Phone number or email is required." });
      }
      const normPhone = normalizePhone(identifier);
      const emailLower = identifier.toLowerCase();
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const p = getPool();
      const userRes = await p.query(
        `SELECT id, full_name, phone, email, role FROM lucky_draw.users WHERE phone = $1 OR LOWER(COALESCE(email, '')) = $2 LIMIT 1`,
        [normPhone, emailLower]
      );
      const user = userRes.rows[0];
      if (!user) {
        return res.json({
          ok: true,
          message: "If an account exists, a recovery verification code has been dispatched via Super Admin Telegram alert."
        });
      }
      const code = String(crypto2.randomInt(1e5, 999999));
      const codeHash = crypto2.createHash("sha256").update(`${user.id}:${code}:${getEnvConfig().jwtSecret}`).digest("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1e3);
      await p.query(
        `INSERT INTO lucky_draw.password_reset_tokens (user_id, code_hash, expires_at, requested_ip) VALUES ($1, $2, $3, $4)`,
        [user.id, codeHash, expiresAt, ip]
      );
      const tg = await sendTelegramAlert(
        `\u{1F510} [DIGAF LUCKY DRAW \u2014 PASSWORD RECOVERY]

\u{1F464} User: ${user.full_name} (${user.role})
\u{1F4DE} Phone: ${user.phone}
` + (user.email ? `\u{1F4E7} Email: ${user.email}
` : "") + `\u{1F310} IP: ${ip}
\u{1F511} 6-Digit Recovery Code: ${code}
\u23F3 Expires in 15 minutes.`
      );
      await writeAuditLog({
        actor: { userId: user.id, name: user.full_name, role: user.role, ip },
        action: "PASSWORD_RECOVERY_REQUESTED",
        entityType: "user",
        entityId: user.id,
        after: { telegramAlertSent: tg.sent }
      });
      return res.json({
        ok: true,
        telegramDispatched: tg.sent,
        message: tg.sent ? "Recovery code sent to Super Admin Telegram. Request the 6-digit code from Zewdneh and enter it below." : "Recovery code generated. Ask Super Admin Zewdneh to approve/provide your reset or configure TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID."
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to process password recovery request." });
    }
  });
  app2.post("/api/auth/password-recovery/confirm", rateLimitMiddleware("pwd_confirm", 10, 3e5), async (req, res) => {
    try {
      const { identifier, code, newPassword } = req.body || {};
      const rawId = String(identifier || "").trim();
      const cleanCode = String(code || "").trim();
      if (!rawId || !cleanCode || !newPassword || String(newPassword).length < 8) {
        return res.status(400).json({ error: "Identifier, 6-digit recovery code, and new password (min 8 chars) are required." });
      }
      const normPhone = normalizePhone(rawId);
      const emailLower = rawId.toLowerCase();
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      await withTransaction(async (client) => {
        const uRes = await client.query(
          `SELECT id, full_name, role FROM lucky_draw.users WHERE phone = $1 OR LOWER(COALESCE(email, '')) = $2 LIMIT 1`,
          [normPhone, emailLower]
        );
        const user = uRes.rows[0];
        if (!user) {
          throw Object.assign(new Error("Invalid recovery code or account."), { status: 400 });
        }
        const expectedHash = crypto2.createHash("sha256").update(`${user.id}:${cleanCode}:${getEnvConfig().jwtSecret}`).digest("hex");
        const tokRes = await client.query(
          `
          SELECT id, code_hash FROM lucky_draw.password_reset_tokens
          WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()
          ORDER BY created_at DESC LIMIT 5
          `,
          [user.id]
        );
        const matched = tokRes.rows.find((row) => {
          const a = Buffer.from(row.code_hash);
          const b = Buffer.from(expectedHash);
          return a.length === b.length && crypto2.timingSafeEqual(a, b);
        });
        if (!matched) {
          throw Object.assign(new Error("Invalid or expired recovery code."), { status: 400 });
        }
        const pwdHash = hashPassword(String(newPassword));
        await client.query(`UPDATE lucky_draw.users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [pwdHash, user.id]);
        await client.query(`UPDATE lucky_draw.password_reset_tokens SET used_at = NOW() WHERE id = $1`, [matched.id]);
        await client.query(`UPDATE lucky_draw.sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [user.id]);
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.full_name, role: user.role, ip },
            action: "PASSWORD_RESET_COMPLETED",
            entityType: "user",
            entityId: user.id
          },
          client
        );
      });
      return res.json({ ok: true, message: "Password updated successfully. You may now sign in." });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to reset password." });
    }
  });
}

// server/routes.ts
import crypto6 from "node:crypto";

// server/finance.ts
function roundEtb(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
function computeEventFinancials(params) {
  const pct = Math.min(100, Math.max(0, Number(params.ownerDeductionPct || 0)));
  const grossAmountEtb = params.mode === "paid" ? roundEtb(params.verifiedPaymentsSumEtb) : 0;
  const simulatedPoolEtb = params.mode === "demo" ? roundEtb(params.totalEntries * params.entryPriceEtb) : grossAmountEtb;
  const effectivePoolBasisEtb = params.mode === "paid" ? grossAmountEtb : simulatedPoolEtb;
  const ownerDeductionEtb = roundEtb(effectivePoolBasisEtb * pct / 100);
  const netPrizePoolEtb = roundEtb(effectivePoolBasisEtb - ownerDeductionEtb);
  const computedPrizes = [...params.prizes].sort((a, b) => a.rank - b.rank).map((p) => {
    const amount = p.allocationMode === "percentage" ? roundEtb(netPrizePoolEtb * Number(p.percentageShare || 0) / 100) : roundEtb(Number(p.fixedAmountEtb || 0));
    return {
      ...p,
      computedAmountEtb: amount
    };
  });
  const totalAllocatedEtb = roundEtb(computedPrizes.reduce((sum, p) => sum + p.computedAmountEtb, 0));
  const remainingBalanceEtb = roundEtb(netPrizePoolEtb - totalAllocatedEtb);
  const totalPctShares = computedPrizes.filter((p) => p.allocationMode === "percentage").reduce((sum, p) => sum + Number(p.percentageShare || 0), 0);
  let isPoolSufficient = true;
  let insufficiencyReason = null;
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
    insufficiencyReason
  };
}
async function loadEventFinancials(eventId, client) {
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
      notes: r.notes || ""
    }))
  });
}

// server/verifyEt.ts
import crypto3 from "node:crypto";
function recipientMatchesConfigured(recipientRaw) {
  const { telebirrAccountHolder, telebirrAccountPhone } = getEnvConfig();
  const norm = recipientRaw.toLowerCase().trim();
  const digits = recipientRaw.replace(/\D/g, "");
  const expectedDigits = normalizePhone(telebirrAccountPhone);
  const expectedCore = expectedDigits.startsWith("0") ? expectedDigits.slice(1) : expectedDigits;
  const holderWords = telebirrAccountHolder.toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
  const matchesPhone = Boolean(expectedCore && digits.includes(expectedCore));
  const matchesHolder = holderWords.length > 0 && holderWords.every((w) => norm.includes(w));
  return matchesPhone || matchesHolder;
}
function evaluateVerifyPayload(payload, expectedAmountEtb) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  const rawStatus = String(payload?.status || data?.status || "").toLowerCase().trim();
  const requestId = payload?.requestId || data?.requestId || payload?.transaction_id || data?.transaction_id || void 0;
  if (rawStatus === "not-found" || rawStatus === "not_found") {
    return {
      status: "not_found",
      requestId,
      reason: payload?.message || data?.message || "Telebirr transaction reference was not found on Verify.et.",
      rawPayload: payload
    };
  }
  if (rawStatus === "pending" || rawStatus === "processing" || rawStatus === "queued") {
    return {
      status: "pending",
      requestId,
      reason: payload?.message || "Verification is pending asynchronous completion from Verify.et.",
      rawPayload: payload
    };
  }
  if (rawStatus === "failed" || rawStatus === "error" || payload?.verified === false && rawStatus !== "") {
    return {
      status: "failed",
      requestId,
      reason: payload?.message || data?.message || "Verify.et marked this transaction verification as failed.",
      rawPayload: payload
    };
  }
  const isSuccess = rawStatus === "verified" || rawStatus === "completed" || rawStatus === "success" || payload?.verified === true || data?.verified === true;
  if (!isSuccess) {
    return {
      status: requestId ? "pending" : "failed",
      requestId,
      reason: payload?.message || "Verification did not confirm a completed Telebirr transfer.",
      rawPayload: payload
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
    data?.creditedPartyAccountNo
  ].filter(Boolean).map((v) => String(v).trim()).join(" \xB7 ");
  if (currency !== "ETB") {
    return {
      status: "rejected",
      requestId,
      amount,
      currency,
      payer,
      recipient,
      reason: `Currency mismatch: received ${currency}, expected ETB.`,
      rawPayload: payload
    };
  }
  if (!Number.isFinite(amount) || amount + 1e-3 < expectedAmountEtb) {
    return {
      status: "rejected",
      requestId,
      amount,
      currency,
      payer,
      recipient,
      reason: `Amount mismatch: verified ${amount.toFixed(2)} ETB, required ${expectedAmountEtb.toFixed(2)} ETB.`,
      rawPayload: payload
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
      rawPayload: payload
    };
  }
  return {
    status: "verified",
    requestId,
    amount,
    currency,
    payer,
    recipient,
    rawPayload: payload
  };
}
async function callVerifyEtTelebirr(params) {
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
      "Idempotency-Key": params.idempotencyKey
    },
    body: JSON.stringify({
      bank: "telebirr",
      transactionNumber: params.transactionNumber.trim()
    }),
    signal: AbortSignal.timeout(15e3)
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 202) {
    return {
      status: "pending",
      requestId: json?.requestId || json?.data?.requestId,
      reason: json?.message || "Verification accepted (202) and awaiting asynchronous webhook confirmation.",
      rawPayload: json
    };
  }
  if (res.status === 404) {
    return {
      status: "not_found",
      requestId: json?.requestId,
      reason: json?.message || "Transaction reference not found on Verify.et.",
      rawPayload: json
    };
  }
  if (!res.ok) {
    return {
      status: res.status >= 500 ? "pending" : "failed",
      requestId: json?.requestId,
      reason: json?.message || json?.error || `Verify.et returned HTTP ${res.status}`,
      rawPayload: json
    };
  }
  return evaluateVerifyPayload(json, params.expectedAmountEtb);
}
function verifyWebhookSignature(params) {
  const { verifyEtWebhookSecret } = getEnvConfig();
  if (!verifyEtWebhookSecret) {
    return { valid: false, reason: "VERIFY_ET_WEBHOOK_SECRET is not configured on the server." };
  }
  const ts = params.timestampHeader.trim();
  const sig = params.signatureHeader.trim();
  if (!ts || !sig) {
    return { valid: false, reason: "Missing X-Webhook-Timestamp or X-Webhook-Signature header." };
  }
  const parsedMs = /^\d+$/.test(ts) ? ts.length <= 10 ? Number(ts) * 1e3 : Number(ts) : Date.parse(ts);
  if (!Number.isFinite(parsedMs) || Math.abs(Date.now() - parsedMs) > 5 * 60 * 1e3) {
    return { valid: false, reason: "Webhook timestamp is invalid or outside the 5-minute tolerance window." };
  }
  const signedPayload = `${ts}.${params.rawBody}`;
  const expectedHex = crypto3.createHmac("sha256", verifyEtWebhookSecret).update(signedPayload).digest("hex");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedHex, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto3.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: "Invalid HMAC-SHA256 webhook signature." };
  }
  return { valid: true };
}
async function finalizeVerifiedPaymentAndCreateEntry(client, params) {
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
      payment.id
    ]
  );
  let entryId = null;
  if (nextStatus === "verified") {
    const entryCode = `DL-${crypto3.randomBytes(3).toString("hex").toUpperCase()}`;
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
        reason: params.parsed.reason || null
      }
    },
    client
  );
  return { entryId, status: nextStatus };
}
async function processVerifyEtWebhookEvent(params) {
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
    const data = params.payload?.data && typeof params.payload.data === "object" ? params.payload.data : params.payload;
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
          after: { reqId, txNum, eventType: params.eventType }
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
      ip: params.ip
    });
    return { processed: true, status: finalized.status };
  }, "SERIALIZABLE");
}

// server/drawEngine.ts
import crypto4 from "node:crypto";
async function executeSecureLotteryDraw(params) {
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
    const finance = await loadEventFinancials(event.id, client);
    if (!finance.isPoolSufficient) {
      throw Object.assign(
        new Error(finance.insufficiencyReason || "Available prize pool funds are insufficient for configured prizes."),
        { status: 400 }
      );
    }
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
      entryId: r.entry_id,
      entryCode: r.entry_code,
      userId: r.user_id,
      participantName: r.participant_name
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
    let candidatePool = [...allEntries];
    const selectedEntries = [];
    for (let rank = 1; rank <= winnerTargetCount; rank++) {
      const idx = crypto4.randomInt(0, candidatePool.length);
      const chosen = candidatePool[idx];
      const entropyHex = crypto4.randomBytes(16).toString("hex");
      selectedEntries.push({ rank, entry: chosen, randomEntropyHex: entropyHex });
      if (!event.allow_repeat_winners) {
        candidatePool = candidatePool.filter((c) => c.userId !== chosen.userId && c.entryId !== chosen.entryId);
        if (candidatePool.length === 0 && rank < winnerTargetCount) break;
      }
    }
    const commitHash = crypto4.createHash("sha256").update(
      JSON.stringify({
        eventId: event.id,
        entryIds: allEntries.map((e) => e.entryId),
        picks: selectedEntries.map((s) => ({
          rank: s.rank,
          entryId: s.entry.entryId,
          entropy: s.randomEntropyHex
        })),
        timestamp: Date.now()
      })
    ).digest("hex");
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
        params.actorUserId
      ]
    );
    const drawExecutionId = execRes.rows[0].id;
    const executedAt = new Date(execRes.rows[0].executed_at).toISOString();
    const winnersOut = [];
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
          awardedAmount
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
        awardedAmountEtb: awardedAmount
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
          winners: winnersOut
        }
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
        participantName: e.participantName
      })),
      winners: winnersOut,
      financialSummary: {
        totalEntries: allEntries.length,
        grossAmountEtb: basisGross,
        ownerDeductionPct: finance.ownerDeductionPct,
        ownerDeductionEtb: finance.ownerDeductionEtb,
        netPrizePoolEtb: finance.netPrizePoolEtb,
        totalAllocatedEtb: finance.totalAllocatedEtb,
        remainingBalanceEtb: finance.remainingBalanceEtb
      },
      executedAt
    };
  }, "SERIALIZABLE");
}

// server/backupService.ts
import crypto5 from "node:crypto";
import { initializeApp, cert, getApps, getApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
var BACKUP_TABLES = [
  "users",
  "compliance_records",
  "app_settings",
  "events",
  "event_prizes",
  "payments",
  "verify_webhook_events",
  "entries",
  "financial_adjustments",
  "draw_executions",
  "winners",
  "audit_logs"
];
function getAes256Key() {
  const { backupEncryptionKey } = getEnvConfig();
  if (!backupEncryptionKey) {
    throw new Error("BACKUP_ENCRYPTION_KEY is not configured. Encrypted Firebase backups require a 32-byte key.");
  }
  if (/^[0-9a-fA-F]{64}$/.test(backupEncryptionKey)) {
    return Buffer.from(backupEncryptionKey, "hex");
  }
  return crypto5.createHash("sha256").update(backupEncryptionKey, "utf8").digest();
}
function encryptSnapshotPayload(plainJson) {
  const key = getAes256Key();
  const iv = crypto5.randomBytes(12);
  const cipher = crypto5.createCipheriv("aes-256-gcm", key, iv);
  const compressed = Buffer.from(plainJson, "utf8");
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const sha256Checksum = crypto5.createHash("sha256").update(compressed).digest("hex");
  return {
    ciphertextBase64: encrypted.toString("base64"),
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    sha256Checksum,
    encryptedBytes: encrypted.length
  };
}
function decryptSnapshotPayload(params) {
  const key = getAes256Key();
  const decipher = crypto5.createDecipheriv("aes-256-gcm", key, Buffer.from(params.ivBase64, "base64"));
  decipher.setAuthTag(Buffer.from(params.authTagBase64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(params.ciphertextBase64, "base64")),
    decipher.final()
  ]);
  const plainJson = decrypted.toString("utf8");
  if (params.expectedSha256) {
    const actualHash = crypto5.createHash("sha256").update(decrypted).digest("hex");
    if (actualHash !== params.expectedSha256) {
      throw new Error("Backup integrity check failed: SHA-256 checksum mismatch.");
    }
  }
  return plainJson;
}
function getFirebaseBackupDb() {
  const env = getEnvConfig();
  if (!env.firebaseProjectId || !env.firebaseClientEmail || !env.firebasePrivateKey) {
    throw new Error(
      "Firebase Admin credentials (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY) are not configured."
    );
  }
  const appName = "digaf-lucky-draw-backup";
  const existing = getApps().find((a) => a.name === appName);
  const app2 = existing ? getApp(appName) : initializeApp(
    {
      credential: cert({
        projectId: env.firebaseProjectId,
        clientEmail: env.firebaseClientEmail,
        privateKey: env.firebasePrivateKey
      }),
      storageBucket: env.firebaseStorageBucket || void 0
    },
    appName
  );
  return env.firebaseDatabaseId && env.firebaseDatabaseId !== "(default)" ? getFirestore(app2, env.firebaseDatabaseId) : getFirestore(app2);
}
async function exportDatabaseSnapshot() {
  await ensureLuckyDrawSchema();
  const p = getPool();
  const snapshot = {};
  const counts = {};
  for (const table of BACKUP_TABLES) {
    const res = await p.query(`SELECT * FROM lucky_draw.${table}`);
    snapshot[table] = res.rows;
    counts[table] = res.rows.length;
  }
  return { snapshot, counts };
}
async function runEncryptedFirebaseBackup(params) {
  await ensureLuckyDrawSchema();
  const p = getPool();
  const runRow = await p.query(
    `INSERT INTO lucky_draw.backup_runs (trigger_type, status) VALUES ($1, 'running') RETURNING id`,
    [params.triggerType]
  );
  const backupRunId = runRow.rows[0].id;
  try {
    const { snapshot, counts } = await exportDatabaseSnapshot();
    const envelope = JSON.stringify({
      version: 1,
      app: "digaf-staff-lucky-draw",
      schema: "lucky_draw",
      backupRunId,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      counts,
      tables: snapshot
    });
    const enc = encryptSnapshotPayload(envelope);
    const db = getFirebaseBackupDb();
    const backupDocPath = `lucky_draw_backups/${backupRunId}`;
    const CHUNK_SIZE = 5e5;
    const totalChunks = Math.max(1, Math.ceil(enc.ciphertextBase64.length / CHUNK_SIZE));
    const manifestRef = db.collection("lucky_draw_backups").doc(backupRunId);
    await manifestRef.set({
      backupRunId,
      triggerType: params.triggerType,
      algorithm: "aes-256-gcm",
      ivBase64: enc.ivBase64,
      authTagBase64: enc.authTagBase64,
      sha256Checksum: enc.sha256Checksum,
      encryptedBytes: enc.encryptedBytes,
      totalChunks,
      counts,
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    for (let i = 0; i < totalChunks; i++) {
      const slice = enc.ciphertextBase64.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      await manifestRef.collection("chunks").doc(String(i)).set({ index: i, data: slice });
    }
    await p.query(
      `
      UPDATE lucky_draw.backup_runs
      SET status = 'completed',
          firebase_path = $1,
          sha256_checksum = $2,
          encrypted_bytes = $3,
          record_counts_json = $4::jsonb,
          completed_at = NOW()
      WHERE id = $5
      `,
      [backupDocPath, enc.sha256Checksum, enc.encryptedBytes, JSON.stringify(counts), backupRunId]
    );
    await writeAuditLog({
      actor: { userId: params.actorUserId || null, name: params.actorName || "Backup Scheduler", role: params.actorUserId ? "super_admin" : "system", ip: params.ip || "" },
      action: "FIREBASE_BACKUP_COMPLETED",
      entityType: "backup_run",
      entityId: backupRunId,
      after: { firebasePath: backupDocPath, sha256Checksum: enc.sha256Checksum, encryptedBytes: enc.encryptedBytes, counts }
    });
    return {
      backupRunId,
      status: "completed",
      firebasePath: backupDocPath,
      sha256Checksum: enc.sha256Checksum,
      encryptedBytes: enc.encryptedBytes,
      counts
    };
  } catch (err) {
    const errMsg = err?.message || "Unknown backup error";
    const tg = await sendTelegramAlert(
      `\u{1F6A8} [DIGAF LUCKY DRAW \u2014 BACKUP FAILURE ALERT]

Trigger: ${params.triggerType}
Backup ID: ${backupRunId}
Time: ${(/* @__PURE__ */ new Date()).toISOString()}
Error: ${errMsg}`
    );
    await p.query(
      `
      UPDATE lucky_draw.backup_runs
      SET status = 'failed',
          alert_sent = $1,
          error_message = $2,
          completed_at = NOW()
      WHERE id = $3
      `,
      [tg.sent, errMsg, backupRunId]
    );
    await writeAuditLog({
      actor: { userId: params.actorUserId || null, name: params.actorName || "Backup Scheduler", role: "system", ip: params.ip || "" },
      action: "FIREBASE_BACKUP_FAILED",
      entityType: "backup_run",
      entityId: backupRunId,
      after: { error: errMsg, telegramAlertSent: tg.sent }
    }).catch(() => {
    });
    return {
      backupRunId,
      status: "failed",
      firebasePath: "",
      sha256Checksum: "",
      encryptedBytes: 0,
      counts: {},
      errorMessage: errMsg
    };
  }
}
async function verifyAndDownloadFirebaseBackup(backupRunId) {
  const db = getFirebaseBackupDb();
  const manifestSnap = await db.collection("lucky_draw_backups").doc(backupRunId).get();
  if (!manifestSnap.exists) {
    throw Object.assign(new Error("Backup manifest not found in Firebase."), { status: 404 });
  }
  const manifest = manifestSnap.data();
  const chunkSnap = await db.collection("lucky_draw_backups").doc(backupRunId).collection("chunks").orderBy("index", "asc").get();
  const ciphertextBase64 = chunkSnap.docs.map((d) => String(d.data()?.data || "")).join("");
  const decryptedJson = decryptSnapshotPayload({
    ciphertextBase64,
    ivBase64: String(manifest.ivBase64 || ""),
    authTagBase64: String(manifest.authTagBase64 || ""),
    expectedSha256: String(manifest.sha256Checksum || "")
  });
  return { manifest, decryptedJson };
}
async function restoreFromEncryptedFirebaseBackup(params) {
  const { decryptedJson } = await verifyAndDownloadFirebaseBackup(params.backupRunId);
  const parsed = JSON.parse(decryptedJson);
  if (parsed.schema !== "lucky_draw" || !parsed.tables) {
    throw new Error("Invalid Lucky Draw backup payload.");
  }
  return withTransaction(async (client) => {
    await client.query(`
      TRUNCATE TABLE
        lucky_draw.winners,
        lucky_draw.draw_executions,
        lucky_draw.financial_adjustments,
        lucky_draw.entries,
        lucky_draw.verify_webhook_events,
        lucky_draw.payments,
        lucky_draw.event_prizes,
        lucky_draw.events,
        lucky_draw.compliance_records,
        lucky_draw.app_settings,
        lucky_draw.audit_logs,
        lucky_draw.users
      RESTART IDENTITY CASCADE;
    `);
    const restoredCounts = {};
    for (const table of BACKUP_TABLES) {
      const rows = parsed.tables[table] || [];
      restoredCounts[table] = rows.length;
      for (const row of rows) {
        const cols = Object.keys(row);
        if (cols.length === 0) continue;
        const safeCols = cols.filter((c) => /^[a-z0-9_]+$/.test(c));
        const colSql = safeCols.map((c) => `"${c}"`).join(", ");
        const placeholders = safeCols.map((_, idx) => `$${idx + 1}`).join(", ");
        const values = safeCols.map((c) => row[c]);
        await client.query(`INSERT INTO lucky_draw.${table} (${colSql}) VALUES (${placeholders})`, values);
      }
    }
    await writeAuditLog(
      {
        actor: { userId: params.actorUserId, name: params.actorName, role: "super_admin", ip: params.ip },
        action: "FIREBASE_BACKUP_RESTORED",
        entityType: "backup_run",
        entityId: params.backupRunId,
        after: { restoredCounts }
      },
      client
    );
    return { restoredCounts };
  }, "SERIALIZABLE");
}

// server/routes.ts
async function hasActiveComplianceApproval() {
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
function registerApiRoutes(app2) {
  app2.get("/api/health", async (_req, res) => {
    const env = getEnvConfig();
    let dbConnected = false;
    let dbError = null;
    if (isDatabaseConfigured()) {
      try {
        await ensureLuckyDrawSchema();
        await getPool().query("SELECT 1");
        dbConnected = true;
      } catch (err) {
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
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  app2.get("/api/staff/overview", requireAuth, async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const p = getPool();
      const userId = req.authUser.id;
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
      const prizesByEvent = /* @__PURE__ */ new Map();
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
          instructions: platformConfig.instructions || ""
        },
        events: eventsRes.rows.map((ev) => ({
          ...ev,
          entry_price_etb: Number(ev.entry_price_etb),
          prizes: prizesByEvent.get(ev.id) || []
        })),
        myPayments: myPaymentsRes.rows,
        myEntries: myEntriesRes.rows,
        publishedWinners: winnersRes.rows
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load staff overview." });
    }
  });
  app2.post("/api/events/:id/demo-enter", requireAuth, rateLimitMiddleware("demo_enter", 20, 6e4), async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
        const entryCode = `DEMO-${crypto6.randomBytes(3).toString("hex").toUpperCase()}`;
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
            after: { eventId, entryCode }
          },
          client
        );
        return ins.rows[0];
      });
      return res.status(201).json({ entry });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to enter demo draw." });
    }
  });
  app2.post("/api/payments/submit", requireAuth, rateLimitMiddleware("payment_submit", 10, 6e4), async (req, res) => {
    try {
      const { eventId, transactionNumber } = req.body || {};
      const cleanTx = String(transactionNumber || "").trim();
      if (!eventId || cleanTx.length < 4 || cleanTx.length > 100) {
        return res.status(400).json({ error: "Event ID and valid Telebirr transaction number are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
            after: { eventId: ev.id, transactionNumber: cleanTx, expectedAmountEtb: Number(ev.entry_price_etb) }
          },
          client
        );
        return { payment: payIns.rows[0], expectedAmountEtb: Number(ev.entry_price_etb) };
      }, "SERIALIZABLE");
      let parsed;
      try {
        parsed = await callVerifyEtTelebirr({
          transactionNumber: cleanTx,
          idempotencyKey: `ld_pay_${created.payment.id}_1`,
          expectedAmountEtb: created.expectedAmountEtb
        });
      } catch (verifyErr) {
        await getPool().query(
          `UPDATE lucky_draw.payments SET failure_reason = $1, updated_at = NOW() WHERE id = $2`,
          [verifyErr?.message || "Verify.et unavailable", created.payment.id]
        );
        return res.status(verifyErr?.status || 502).json({
          error: verifyErr?.message || "Payment saved as pending, but Verify.et verification could not complete.",
          paymentId: created.payment.id,
          status: "pending"
        });
      }
      const finalized = await withTransaction(async (client) => {
        return finalizeVerifiedPaymentAndCreateEntry(client, {
          paymentId: created.payment.id,
          parsed,
          actorName: user.fullName,
          actorRole: user.role,
          ip
        });
      }, "SERIALIZABLE");
      return res.status(200).json({
        paymentId: created.payment.id,
        status: finalized.status,
        entryId: finalized.entryId,
        reason: parsed.reason || null
      });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to submit Telebirr payment." });
    }
  });
  app2.post("/api/payments/:id/recheck", requireAuth, rateLimitMiddleware("payment_recheck", 12, 6e4), async (req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const paymentId = String(req.params.id || "");
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
        expectedAmountEtb: Number(payment.expected_amount_etb)
      });
      const finalized = await withTransaction(async (client) => {
        return finalizeVerifiedPaymentAndCreateEntry(client, {
          paymentId: payment.id,
          parsed,
          actorName: user.fullName,
          actorRole: user.role,
          ip
        });
      }, "SERIALIZABLE");
      return res.json({
        paymentId: payment.id,
        status: finalized.status,
        entryId: finalized.entryId,
        reason: parsed.reason || null
      });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to recheck payment." });
    }
  });
  app2.get("/api/admin/dashboard", requireAuth, requireSuperAdmin, async (_req, res) => {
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
        settingsRes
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
        p.query(`SELECT value_json FROM lucky_draw.app_settings WHERE key = 'platform_config'`)
      ]);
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
          totalWinners: Number(winnersCountRes.rows[0]?.cnt || 0)
        },
        compliance: complianceRes,
        lastBackup: lastBackupRes.rows[0] || null,
        platformConfig: settingsRes.rows[0]?.value_json || {},
        recentEvents: recentEventsRes.rows,
        recentTransactions: recentTxRes.rows
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load admin dashboard." });
    }
  });
  app2.get("/api/admin/users", requireAuth, requireSuperAdmin, async (_req, res) => {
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
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to list users." });
    }
  });
  app2.post("/api/admin/users", requireAuth, requireSuperAdmin, async (req, res) => {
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
            actor: { userId: req.authUser.id, name: req.authUser.fullName, role: "super_admin", ip },
            action: "STAFF_CREATED_BY_ADMIN",
            entityType: "user",
            entityId: ins.rows[0].id,
            after: { fullName: cleanName, phone: normPhone, email: cleanEmail }
          },
          client
        );
        return ins.rows[0];
      });
      return res.status(201).json({ user: created });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to create staff user." });
    }
  });
  app2.patch("/api/admin/users/:id", requireAuth, requireSuperAdmin, async (req, res) => {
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
        const nextDept = department !== void 0 ? String(department).trim() : cur.department;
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
        if (nextStatus === "suspended" || newPassword && String(newPassword).length >= 8) {
          await client.query(`UPDATE lucky_draw.sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [targetId]);
        }
        await writeAuditLog(
          {
            actor: { userId: req.authUser.id, name: req.authUser.fullName, role: "super_admin", ip },
            action: "USER_UPDATED_BY_ADMIN",
            entityType: "user",
            entityId: targetId,
            before: { status: cur.status, fullName: cur.full_name, department: cur.department },
            after: { status: nextStatus, fullName: nextName, department: nextDept, passwordChanged: Boolean(newPassword) }
          },
          client
        );
        return upd.rows[0];
      });
      return res.json({ user: updated });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to update user." });
    }
  });
  app2.get("/api/admin/compliance", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const rows = await getPool().query(`SELECT * FROM lucky_draw.compliance_records ORDER BY created_at DESC`);
      const active = await hasActiveComplianceApproval();
      return res.json({ active, records: rows.rows });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load compliance records." });
    }
  });
  app2.post("/api/admin/compliance", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const { authorityName, permitNumber, issuedDate, expiryDate, documentReference, notes, approveNow } = req.body || {};
      if (!authorityName || !permitNumber || !issuedDate) {
        return res.status(400).json({ error: "Regulatory authority name, permit number, and issued date are required." });
      }
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
            approveNow ? /* @__PURE__ */ new Date() : null
          ]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: approveNow ? "COMPLIANCE_APPROVED" : "COMPLIANCE_RECORDED",
            entityType: "compliance_record",
            entityId: ins.rows[0].id,
            after: ins.rows[0]
          },
          client
        );
        return ins.rows[0];
      });
      return res.status(201).json({ record });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to save compliance record." });
    }
  });
  app2.post("/api/admin/compliance/:id/revoke", requireAuth, requireSuperAdmin, async (req, res) => {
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
            actor: { userId: req.authUser.id, name: req.authUser.fullName, role: "super_admin", ip },
            action: "COMPLIANCE_REVOKED",
            entityType: "compliance_record",
            entityId: id,
            after: upd.rows[0]
          },
          client
        );
      });
      return res.json({ ok: true });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to revoke compliance." });
    }
  });
  app2.get("/api/admin/settings", requireAuth, requireSuperAdmin, async (_req, res) => {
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
          cronSecretSet: Boolean(env.cronSecret)
        }
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load settings." });
    }
  });
  app2.put("/api/admin/settings", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const { accountHolder, phoneNumber, defaultEntryPriceEtb, allowStaffSelfSignup, demoModeEnabled, instructions } = req.body || {};
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
      const nextVal = {
        provider: "Telebirr",
        accountHolder: String(accountHolder || "Zewdneh").trim(),
        phoneNumber: normalizePhone(phoneNumber || "0988286610"),
        defaultEntryPriceEtb: Math.max(1, Number(defaultEntryPriceEtb || 20)),
        allowStaffSelfSignup: allowStaffSelfSignup !== false,
        demoModeEnabled: demoModeEnabled !== false,
        backupSchedule: "0 2 * * *",
        instructions: String(instructions || "").trim()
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
            after: nextVal
          },
          client
        );
      });
      return res.json({ settings: nextVal });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to update settings." });
    }
  });
  app2.post("/api/admin/telegram/test", requireAuth, requireSuperAdmin, async (req, res) => {
    const result = await sendTelegramAlert(
      `\u2705 [DIGAF STAFF LUCKY DRAW \u2014 TEST ALERT]
Super Admin ${req.authUser.fullName} verified Telegram alert connectivity at ${(/* @__PURE__ */ new Date()).toISOString()}.`
    );
    if (!result.sent) {
      return res.status(400).json({ error: result.error || "Failed to send Telegram test message." });
    }
    return res.json({ ok: true, message: "Test alert sent to Telegram." });
  });
  app2.get("/api/admin/events", requireAuth, requireSuperAdmin, async (_req, res) => {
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
          winners: winnersRes.rows
        });
      }
      return res.json({ events: detailed });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to list events." });
    }
  });
  app2.post("/api/admin/events", requireAuth, requireSuperAdmin, async (req, res) => {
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
        prizes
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
      const user = req.authUser;
      const created = await withTransaction(async (client) => {
        let complianceId = null;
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
            user.id
          ]
        );
        const ev = evRes.rows[0];
        const prizeList = Array.isArray(prizes) ? prizes : [];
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
              String(pItem.notes || "").trim()
            ]
          );
        }
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.fullName, role: "super_admin", ip },
            action: "EVENT_CREATED",
            entityType: "event",
            entityId: ev.id,
            after: { title: ev.title, mode: evMode, status: evStatus, maxWinners: numWinners, deduction }
          },
          client
        );
        return ev;
      });
      const financials = await loadEventFinancials(created.id);
      return res.status(201).json({ event: created, financials });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to create event." });
    }
  });
  app2.patch("/api/admin/events/:id", requireAuth, requireSuperAdmin, async (req, res) => {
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
        prizes
      } = req.body || {};
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
        const nextPct = ownerDeductionPct !== void 0 ? Math.min(100, Math.max(0, Number(ownerDeductionPct))) : prevPct;
        if (Math.abs(nextPct - prevPct) > 1e-3) {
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
              user.id
            ]
          );
        }
        const nextMaxWinners = maxWinners !== void 0 ? Math.min(3, Math.max(1, Number(maxWinners))) : cur.max_winners;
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
            title !== void 0 ? String(title).trim() : cur.title,
            description !== void 0 ? String(description).trim() : cur.description,
            nextStatus,
            participationDeadline ? new Date(participationDeadline).toISOString() : cur.participation_deadline,
            entryPriceEtb !== void 0 ? Math.max(0, Number(entryPriceEtb)) : cur.entry_price_etb,
            nextMaxWinners,
            nextPct,
            allowRepeatWinners !== void 0 ? Boolean(allowRepeatWinners) : cur.allow_repeat_winners,
            eventId
          ]
        );
        if (Array.isArray(prizes)) {
          await client.query(`DELETE FROM lucky_draw.event_prizes WHERE event_id = $1`, [eventId]);
          for (const pItem of prizes.slice(0, nextMaxWinners)) {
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
                String(pItem.notes || "").trim()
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
            after: { status: nextStatus, ownerDeductionPct: nextPct }
          },
          client
        );
        return upd.rows[0];
      });
      const financials = await loadEventFinancials(eventId);
      return res.json({ event: updated, financials });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to update event." });
    }
  });
  app2.post("/api/admin/events/:id/seed-demo-participants", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const customNames = Array.isArray(req.body?.names) && req.body.names.length > 0 ? req.body.names.map((n) => String(n).trim()).filter(Boolean) : [
        "Abebe Kebede",
        "Tigist Alemu",
        "Dawit Tadesse",
        "Hanna Bekele",
        "Yohannes Tesfaye",
        "Selamawit Girma",
        "Mekdes Haile",
        "Samuel Getachew",
        "Rahel Demissie",
        "Bereket Assefa"
      ];
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const user = req.authUser;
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
        const inserted = [];
        for (const name of customNames.slice(0, 30)) {
          const entryCode = `DEMO-${crypto6.randomBytes(3).toString("hex").toUpperCase()}`;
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
            after: { count: inserted.length }
          },
          client
        );
        return inserted;
      });
      return res.status(201).json({ count: added.length, entries: added });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to add demo participants." });
    }
  });
  app2.post("/api/admin/events/:id/draw", requireAuth, requireSuperAdmin, rateLimitMiddleware("execute_draw", 10, 6e4), async (req, res) => {
    try {
      const eventId = String(req.params.id || "");
      const presentationMode = req.body?.presentationMode === "rolling" ? "rolling" : "wheel";
      const ip = getClientIp(req.headers, req.socket.remoteAddress);
      const drawResult = await executeSecureLotteryDraw({
        eventId,
        presentationMode,
        actorUserId: req.authUser.id,
        actorName: req.authUser.fullName,
        ip
      });
      return res.json({ draw: drawResult });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to execute draw." });
    }
  });
  app2.get("/api/admin/events/:id/draw-stage", requireAuth, requireSuperAdmin, async (req, res) => {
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
          participantName: r.participant_name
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
          awardedAmountEtb: Number(w.awarded_amount_etb)
        }))
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load draw stage." });
    }
  });
  app2.get("/api/admin/payments", requireAuth, requireSuperAdmin, async (_req, res) => {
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
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to list payments." });
    }
  });
  app2.get("/api/admin/reports", requireAuth, requireSuperAdmin, async (_req, res) => {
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
        `)
      ]);
      const financialsByEvent = [];
      for (const ev of eventsRes.rows) {
        financialsByEvent.push({
          eventTitle: ev.title,
          ...await loadEventFinancials(ev.id)
        });
      }
      return res.json({
        participants: participantsRes.rows,
        payments: paymentsRes.rows,
        winners: winnersRes.rows,
        events: eventsRes.rows,
        financials: financialsByEvent,
        adjustments: adjustmentsRes.rows
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to generate reports." });
    }
  });
  app2.get("/api/admin/audit-logs", requireAuth, requireSuperAdmin, async (_req, res) => {
    try {
      await ensureLuckyDrawSchema();
      const rows = await getPool().query(`SELECT * FROM lucky_draw.audit_logs ORDER BY created_at DESC LIMIT 300`);
      return res.json({ logs: rows.rows });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load audit logs." });
    }
  });
  app2.get("/api/admin/backups", requireAuth, requireSuperAdmin, async (_req, res) => {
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
        encryptionConfigured: Boolean(env.backupEncryptionKey)
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || "Failed to load backup monitoring." });
    }
  });
  app2.post("/api/admin/backups/run", requireAuth, requireSuperAdmin, async (req, res) => {
    const result = await runEncryptedFirebaseBackup({
      triggerType: "manual",
      actorUserId: req.authUser.id,
      actorName: req.authUser.fullName,
      ip: getClientIp(req.headers, req.socket.remoteAddress)
    });
    if (result.status === "failed") {
      return res.status(500).json({ error: result.errorMessage, run: result });
    }
    return res.json({ run: result });
  });
  app2.post("/api/admin/backups/:id/verify", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      const backupId = String(req.params.id || "");
      const { manifest, decryptedJson } = await verifyAndDownloadFirebaseBackup(backupId);
      const parsed = JSON.parse(decryptedJson);
      return res.json({
        verified: true,
        backupRunId: backupId,
        sha256Checksum: manifest.sha256Checksum,
        counts: parsed.counts,
        createdAt: manifest.createdAt
      });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Backup verification failed." });
    }
  });
  app2.post("/api/admin/backups/:id/restore", requireAuth, requireSuperAdmin, async (req, res) => {
    try {
      if (req.body?.confirmPhrase !== "RESTORE LUCKY DRAW") {
        return res.status(400).json({ error: 'Confirmation phrase "RESTORE LUCKY DRAW" is required.' });
      }
      const backupId = String(req.params.id || "");
      const result = await restoreFromEncryptedFirebaseBackup({
        backupRunId: backupId,
        actorUserId: req.authUser.id,
        actorName: req.authUser.fullName,
        ip: getClientIp(req.headers, req.socket.remoteAddress)
      });
      return res.json({ ok: true, ...result });
    } catch (err) {
      return res.status(err?.status || 500).json({ error: err?.message || "Backup restore failed." });
    }
  });
}

// server/app.ts
function createApp() {
  const app2 = express();
  app2.disable("x-powered-by");
  app2.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });
  app2.post(
    "/api/webhooks/verify-et",
    express.raw({ type: "application/json", limit: "2mb" }),
    async (req, res) => {
      try {
        const isTestPing = String(req.header("X-Webhook-Test") || "").toLowerCase() === "true";
        const timestamp = req.header("X-Webhook-Timestamp") || "";
        const signature = req.header("X-Webhook-Signature") || "";
        const eventId = req.header("X-Webhook-Event-Id") || "";
        const eventType = req.header("X-Webhook-Event") || "verification.completed";
        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
        if (isTestPing && !signature) {
          return res.status(204).send();
        }
        const sigCheck = verifyWebhookSignature({
          timestampHeader: timestamp,
          signatureHeader: signature,
          rawBody
        });
        if (!sigCheck.valid) {
          return res.status(401).json({ error: sigCheck.reason || "Invalid webhook signature" });
        }
        if (isTestPing) {
          return res.status(204).send();
        }
        await ensureLuckyDrawSchema();
        const payload = JSON.parse(rawBody || "{}");
        const resolvedEventId = eventId || String(payload?.id || payload?.eventId || "");
        if (!resolvedEventId) {
          return res.status(400).json({ error: "Missing X-Webhook-Event-Id" });
        }
        await processVerifyEtWebhookEvent({
          eventId: resolvedEventId,
          eventType: String(payload?.type || eventType),
          payload,
          ip: getClientIp(req.headers, req.socket.remoteAddress)
        });
        return res.status(204).send();
      } catch (err) {
        return res.status(500).json({ error: err?.message || "Webhook processing error" });
      }
    }
  );
  app2.all("/api/cron/backup", async (req, res) => {
    const { cronSecret } = getEnvConfig();
    const authHeader = String(req.headers.authorization || "");
    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return res.status(401).json({ error: "Unauthorized cron invocation" });
    }
    const result = await runEncryptedFirebaseBackup({
      triggerType: "cron",
      actorName: "Vercel Cron Scheduler",
      ip: getClientIp(req.headers, req.socket.remoteAddress)
    });
    return res.status(result.status === "completed" ? 200 : 500).json(result);
  });
  app2.use(express.json({ limit: "4mb" }));
  registerAuthRoutes(app2);
  registerApiRoutes(app2);
  app2.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });
  return app2;
}

// server/vercelEntry.ts
var app = createApp();
var vercelEntry_default = app;
export {
  vercelEntry_default as default
};
