import crypto from "node:crypto";
import { initializeApp, cert, getApps, getApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getEnvConfig } from "./config";
import { ensureLuckyDrawSchema, getPool, withTransaction } from "./db";
import { sendTelegramAlert, writeAuditLog } from "./audit";

const BACKUP_TABLES = [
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
  "audit_logs",
] as const;

function getAes256Key(): Buffer {
  const { backupEncryptionKey } = getEnvConfig();
  if (!backupEncryptionKey) {
    throw new Error("BACKUP_ENCRYPTION_KEY is not configured. Encrypted Firebase backups require a 32-byte key.");
  }
  if (/^[0-9a-fA-F]{64}$/.test(backupEncryptionKey)) {
    return Buffer.from(backupEncryptionKey, "hex");
  }
  return crypto.createHash("sha256").update(backupEncryptionKey, "utf8").digest();
}

export function encryptSnapshotPayload(plainJson: string): {
  ciphertextBase64: string;
  ivBase64: string;
  authTagBase64: string;
  sha256Checksum: string;
  encryptedBytes: number;
} {
  const key = getAes256Key();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const compressed = Buffer.from(plainJson, "utf8");
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const sha256Checksum = crypto.createHash("sha256").update(compressed).digest("hex");

  return {
    ciphertextBase64: encrypted.toString("base64"),
    ivBase64: iv.toString("base64"),
    authTagBase64: authTag.toString("base64"),
    sha256Checksum,
    encryptedBytes: encrypted.length,
  };
}

export function decryptSnapshotPayload(params: {
  ciphertextBase64: string;
  ivBase64: string;
  authTagBase64: string;
  expectedSha256?: string;
}): string {
  const key = getAes256Key();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(params.ivBase64, "base64"));
  decipher.setAuthTag(Buffer.from(params.authTagBase64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(params.ciphertextBase64, "base64")),
    decipher.final(),
  ]);
  const plainJson = decrypted.toString("utf8");
  if (params.expectedSha256) {
    const actualHash = crypto.createHash("sha256").update(decrypted).digest("hex");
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
  const app = existing
    ? getApp(appName)
    : initializeApp(
        {
          credential: cert({
            projectId: env.firebaseProjectId,
            clientEmail: env.firebaseClientEmail,
            privateKey: env.firebasePrivateKey,
          }),
          storageBucket: env.firebaseStorageBucket || undefined,
        },
        appName
      );

  return env.firebaseDatabaseId && env.firebaseDatabaseId !== "(default)"
    ? getFirestore(app, env.firebaseDatabaseId)
    : getFirestore(app);
}

export async function exportDatabaseSnapshot(): Promise<{
  snapshot: Record<string, any[]>;
  counts: Record<string, number>;
}> {
  await ensureLuckyDrawSchema();
  const p = getPool();
  const snapshot: Record<string, any[]> = {};
  const counts: Record<string, number> = {};

  for (const table of BACKUP_TABLES) {
    const res = await p.query(`SELECT * FROM lucky_draw.${table}`);
    snapshot[table] = res.rows;
    counts[table] = res.rows.length;
  }

  return { snapshot, counts };
}

export async function runEncryptedFirebaseBackup(params: {
  triggerType: "manual" | "cron";
  actorUserId?: string | null;
  actorName?: string;
  ip?: string;
}): Promise<{
  backupRunId: string;
  status: "completed" | "failed";
  firebasePath: string;
  sha256Checksum: string;
  encryptedBytes: number;
  counts: Record<string, number>;
  errorMessage?: string;
}> {
  await ensureLuckyDrawSchema();
  const p = getPool();
  const runRow = await p.query(
    `INSERT INTO lucky_draw.backup_runs (trigger_type, status) VALUES ($1, 'running') RETURNING id`,
    [params.triggerType]
  );
  const backupRunId = runRow.rows[0].id as string;

  try {
    const { snapshot, counts } = await exportDatabaseSnapshot();
    const envelope = JSON.stringify({
      version: 1,
      app: "digaf-staff-lucky-draw",
      schema: "lucky_draw",
      backupRunId,
      createdAt: new Date().toISOString(),
      counts,
      tables: snapshot,
    });

    const enc = encryptSnapshotPayload(envelope);
    const db = getFirebaseBackupDb();
    const backupDocPath = `lucky_draw_backups/${backupRunId}`;
    const CHUNK_SIZE = 500_000; // < 1 MiB Firestore document cap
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
      createdAt: new Date().toISOString(),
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
      after: { firebasePath: backupDocPath, sha256Checksum: enc.sha256Checksum, encryptedBytes: enc.encryptedBytes, counts },
    });

    return {
      backupRunId,
      status: "completed",
      firebasePath: backupDocPath,
      sha256Checksum: enc.sha256Checksum,
      encryptedBytes: enc.encryptedBytes,
      counts,
    };
  } catch (err: any) {
    const errMsg = err?.message || "Unknown backup error";
    const tg = await sendTelegramAlert(
      `🚨 [DIGAF LUCKY DRAW — BACKUP FAILURE ALERT]\n\n` +
        `Trigger: ${params.triggerType}\n` +
        `Backup ID: ${backupRunId}\n` +
        `Time: ${new Date().toISOString()}\n` +
        `Error: ${errMsg}`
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
      after: { error: errMsg, telegramAlertSent: tg.sent },
    }).catch(() => {});

    return {
      backupRunId,
      status: "failed",
      firebasePath: "",
      sha256Checksum: "",
      encryptedBytes: 0,
      counts: {},
      errorMessage: errMsg,
    };
  }
}

export async function verifyAndDownloadFirebaseBackup(backupRunId: string): Promise<{
  manifest: Record<string, any>;
  decryptedJson: string;
}> {
  const db = getFirebaseBackupDb();
  const manifestSnap = await db.collection("lucky_draw_backups").doc(backupRunId).get();
  if (!manifestSnap.exists) {
    throw Object.assign(new Error("Backup manifest not found in Firebase."), { status: 404 });
  }
  const manifest = manifestSnap.data() as Record<string, any>;
  const chunkSnap = await db
    .collection("lucky_draw_backups")
    .doc(backupRunId)
    .collection("chunks")
    .orderBy("index", "asc")
    .get();

  const ciphertextBase64 = chunkSnap.docs.map((d) => String(d.data()?.data || "")).join("");
  const decryptedJson = decryptSnapshotPayload({
    ciphertextBase64,
    ivBase64: String(manifest.ivBase64 || ""),
    authTagBase64: String(manifest.authTagBase64 || ""),
    expectedSha256: String(manifest.sha256Checksum || ""),
  });
  return { manifest, decryptedJson };
}

export async function restoreFromEncryptedFirebaseBackup(params: {
  backupRunId: string;
  actorUserId: string;
  actorName: string;
  ip: string;
}): Promise<{ restoredCounts: Record<string, number> }> {
  const { decryptedJson } = await verifyAndDownloadFirebaseBackup(params.backupRunId);
  const parsed = JSON.parse(decryptedJson) as {
    schema: string;
    tables: Record<string, Record<string, any>[]>;
  };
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

    const restoredCounts: Record<string, number> = {};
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
        after: { restoredCounts },
      },
      client
    );

    return { restoredCounts };
  }, "SERIALIZABLE");
}
