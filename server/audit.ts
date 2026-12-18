import type pg from "pg";
import { getPool } from "./db";
import { getEnvConfig } from "./config";

export interface AuditActor {
  userId?: string | null;
  name?: string;
  role?: string;
  ip?: string;
}

export async function writeAuditLog(
  params: {
    actor: AuditActor;
    action: string;
    entityType: string;
    entityId?: string;
    before?: unknown;
    after?: unknown;
  },
  client?: pg.PoolClient
): Promise<void> {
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
      params.before !== undefined ? JSON.stringify(params.before) : null,
      params.after !== undefined ? JSON.stringify(params.after) : null,
      params.actor.ip || "",
    ]
  );
}

export async function sendTelegramAlert(message: string): Promise<{ sent: boolean; error?: string }> {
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
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!res.ok || !json.ok) {
      return { sent: false, error: json.description || `Telegram HTTP ${res.status}` };
    }
    return { sent: true };
  } catch (err: any) {
    return { sent: false, error: err?.message || "Telegram request failed" };
  }
}
