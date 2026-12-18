import crypto from "node:crypto";

const ephemeralJwtSecret = crypto.randomBytes(32).toString("hex");
const ephemeralSessionSecret = crypto.randomBytes(32).toString("hex");

export function getEnvConfig() {
  const databaseUrl = (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
  const jwtSecret = (process.env.JWT_SECRET || process.env.SESSION_SECRET || "").trim() || ephemeralJwtSecret;
  const sessionSecret = (process.env.SESSION_SECRET || process.env.JWT_SECRET || "").trim() || ephemeralSessionSecret;

  return {
    nodeEnv: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT || 3000),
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
    cronSecret: (process.env.CRON_SECRET || "").trim(),
  };
}

export function normalizePhone(raw: string): string {
  const digits = String(raw || "").trim().replace(/[\s\-+()]/g, "");
  if (!digits) return "";
  if (digits.startsWith("251") && digits.length >= 12) return "0" + digits.slice(3);
  if (digits.length === 9 && digits.startsWith("9")) return "0" + digits;
  return digits;
}

export function getClientIp(headers: Record<string, string | string[] | undefined>, fallback?: string): string {
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim().slice(0, 64);
  }
  return (fallback || "unknown").slice(0, 64);
}
