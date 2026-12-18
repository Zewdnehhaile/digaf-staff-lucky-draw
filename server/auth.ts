import crypto from "node:crypto";
import type { Express, Request, Response, NextFunction } from "express";
import { getClientIp, getEnvConfig, normalizePhone } from "./config";
import { ensureLuckyDrawSchema, getPool, isDatabaseConfigured, withTransaction } from "./db";
import { sendTelegramAlert, writeAuditLog } from "./audit";
import { checkRateLimit, rateLimitMiddleware } from "./rateLimit";

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  email: string | null;
  phone: string;
  department: string;
  role: "super_admin" | "staff";
  status: "active" | "suspended";
  jti: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
    }
  }
}

const COOKIE_NAME = "digaf_lucky_session";

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(str: string): string {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}

export function signSessionToken(payload: { userId: string; role: "super_admin" | "staff"; jti: string; expSec: number }): string {
  const { jwtSecret } = getEnvConfig();
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(crypto.createHmac("sha256", jwtSecret).update(encoded).digest());
  return `${encoded}.${sig}`;
}

export function verifySessionTokenSignature(token: string): { userId: string; role: string; jti: string; expSec: number } | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const { jwtSecret } = getEnvConfig();
  const expectedSig = base64UrlEncode(crypto.createHmac("sha256", jwtSecret).update(encoded).digest());
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as { userId: string; role: string; jti: string; expSec: number };
    if (!parsed.userId || !parsed.jti || !parsed.expSec || parsed.expSec < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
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

function setSessionCookie(req: Request, res: Response, token: string, maxAgeSec: number): void {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const attrs = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSec}`,
    isHttps ? "SameSite=None; Secure; Partitioned" : "SameSite=Lax",
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  const attrs = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
    isHttps ? "SameSite=None; Secure; Partitioned" : "SameSite=Lax",
  ];
  res.setHeader("Set-Cookie", attrs.join("; "));
}

async function resolveAuthenticatedUser(req: Request): Promise<{ user: AuthenticatedUser | null; viaCookie: boolean }> {
  const authHeader = req.headers.authorization || "";
  let rawToken: string | null = null;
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
      jti: r.jti,
    },
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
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
  } catch (err: any) {
    return res.status(503).json({ error: err?.message || "Authentication service unavailable." });
  }
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.authUser) {
    return res.status(401).json({ error: "Authentication required." });
  }
  if (req.authUser.role !== "super_admin") {
    return res.status(403).json({ error: "Super Admin privileges required for this action." });
  }
  next();
}

export function registerAuthRoutes(app: Express): void {
  app.get("/api/auth/bootstrap-status", async (_req, res) => {
    if (!isDatabaseConfigured()) {
      return res.json({
        dbConfigured: false,
        needsSuperAdminSetup: true,
        allowStaffSelfSignup: true,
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
        bootstrapKeyRequired: Boolean(getEnvConfig().superAdminBootstrapKey),
      });
    } catch (err: any) {
      return res.status(503).json({
        dbConfigured: true,
        dbError: err?.message || "Database connection error",
        needsSuperAdminSetup: false,
        allowStaffSelfSignup: false,
      });
    }
  });

  app.post("/api/auth/claim-super-admin", rateLimitMiddleware("claim_admin", 10, 60_000), async (req, res) => {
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
        const jti = crypto.randomUUID();
        const maxAgeSec = 7 * 24 * 60 * 60;
        const expiresAt = new Date(Date.now() + maxAgeSec * 1000);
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
            after: { fullName: user.full_name, phone: user.phone, email: user.email },
          },
          client
        );
        return { user, jti, maxAgeSec };
      }, "SERIALIZABLE");

      const token = signSessionToken({
        userId: result.user.id,
        role: "super_admin",
        jti: result.jti,
        expSec: Math.floor(Date.now() / 1000) + result.maxAgeSec,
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
          status: result.user.status,
        },
      });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to initialize Super Admin account." });
    }
  });

  app.post("/api/auth/register", rateLimitMiddleware("register", 15, 60_000), async (req, res) => {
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
        const jti = crypto.randomUUID();
        const maxAgeSec = 7 * 24 * 60 * 60;
        await client.query(
          `INSERT INTO lucky_draw.sessions (jti, user_id, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)`,
          [jti, user.id, new Date(Date.now() + maxAgeSec * 1000), ip, String(req.headers["user-agent"] || "").slice(0, 200)]
        );
        await writeAuditLog(
          {
            actor: { userId: user.id, name: user.full_name, role: "staff", ip },
            action: "STAFF_REGISTERED",
            entityType: "user",
            entityId: user.id,
            after: { fullName: user.full_name, phone: user.phone, department: user.department },
          },
          client
        );
        return { user, jti, maxAgeSec };
      });

      const token = signSessionToken({
        userId: result.user.id,
        role: "staff",
        jti: result.jti,
        expSec: Math.floor(Date.now() / 1000) + result.maxAgeSec,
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
          status: result.user.status,
        },
      });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Registration failed." });
    }
  });

  app.post("/api/auth/login", rateLimitMiddleware("login", 20, 60_000), async (req, res) => {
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

      if (!checkRateLimit(`login_id:${normPhone || emailLower}`, 8, 60_000).allowed) {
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

      const jti = crypto.randomUUID();
      const maxAgeSec = 7 * 24 * 60 * 60;
      await p.query(
        `INSERT INTO lucky_draw.sessions (jti, user_id, expires_at, ip_address, user_agent) VALUES ($1, $2, $3, $4, $5)`,
        [jti, user.id, new Date(Date.now() + maxAgeSec * 1000), ip, String(req.headers["user-agent"] || "").slice(0, 200)]
      );
      await writeAuditLog({
        actor: { userId: user.id, name: user.full_name, role: user.role, ip },
        action: "USER_LOGIN",
        entityType: "session",
        entityId: jti,
      });

      const token = signSessionToken({
        userId: user.id,
        role: user.role,
        jti,
        expSec: Math.floor(Date.now() / 1000) + maxAgeSec,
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
          status: user.status,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Sign-in failed." });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    try {
      const { user } = await resolveAuthenticatedUser(req);
      if (user) {
        await getPool().query(`UPDATE lucky_draw.sessions SET revoked_at = NOW() WHERE jti = $1`, [user.jti]);
        await writeAuditLog({
          actor: { userId: user.id, name: user.fullName, role: user.role, ip: getClientIp(req.headers) },
          action: "USER_LOGOUT",
          entityType: "session",
          entityId: user.jti,
        });
      }
    } catch {
      // always clear cookie
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get("/api/auth/me", async (req, res) => {
    try {
      const { user } = await resolveAuthenticatedUser(req);
      if (!user) return res.status(401).json({ error: "Not authenticated" });
      return res.json({ user });
    } catch (err: any) {
      return res.status(503).json({ error: err?.message || "Session check unavailable" });
    }
  });

  app.post("/api/auth/password-recovery/request", rateLimitMiddleware("pwd_req", 6, 300_000), async (req, res) => {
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
        // Generic response to avoid account enumeration
        return res.json({
          ok: true,
          message: "If an account exists, a recovery verification code has been dispatched via Super Admin Telegram alert.",
        });
      }

      const code = String(crypto.randomInt(100000, 999999));
      const codeHash = crypto.createHash("sha256").update(`${user.id}:${code}:${getEnvConfig().jwtSecret}`).digest("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await p.query(
        `INSERT INTO lucky_draw.password_reset_tokens (user_id, code_hash, expires_at, requested_ip) VALUES ($1, $2, $3, $4)`,
        [user.id, codeHash, expiresAt, ip]
      );

      const tg = await sendTelegramAlert(
        `🔐 [DIGAF LUCKY DRAW — PASSWORD RECOVERY]\n\n` +
          `👤 User: ${user.full_name} (${user.role})\n` +
          `📞 Phone: ${user.phone}\n` +
          (user.email ? `📧 Email: ${user.email}\n` : "") +
          `🌐 IP: ${ip}\n` +
          `🔑 6-Digit Recovery Code: ${code}\n` +
          `⏳ Expires in 15 minutes.`
      );

      await writeAuditLog({
        actor: { userId: user.id, name: user.full_name, role: user.role, ip },
        action: "PASSWORD_RECOVERY_REQUESTED",
        entityType: "user",
        entityId: user.id,
        after: { telegramAlertSent: tg.sent },
      });

      return res.json({
        ok: true,
        telegramDispatched: tg.sent,
        message: tg.sent
          ? "Recovery code sent to Super Admin Telegram. Request the 6-digit code from Zewdneh and enter it below."
          : "Recovery code generated. Ask Super Admin Zewdneh to approve/provide your reset or configure TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID.",
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || "Failed to process password recovery request." });
    }
  });

  app.post("/api/auth/password-recovery/confirm", rateLimitMiddleware("pwd_confirm", 10, 300_000), async (req, res) => {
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

        const expectedHash = crypto.createHash("sha256").update(`${user.id}:${cleanCode}:${getEnvConfig().jwtSecret}`).digest("hex");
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
          return a.length === b.length && crypto.timingSafeEqual(a, b);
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
            entityId: user.id,
          },
          client
        );
      });

      return res.json({ ok: true, message: "Password updated successfully. You may now sign in." });
    } catch (err: any) {
      return res.status(err?.status || 500).json({ error: err?.message || "Failed to reset password." });
    }
  });
}
