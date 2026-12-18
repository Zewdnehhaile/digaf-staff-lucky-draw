import pg from "pg";
import { getEnvConfig } from "./config";

const { Pool } = pg;

let pool: pg.Pool | null = null;
let schemaInitPromise: Promise<void> | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(getEnvConfig().databaseUrl);
}

export function getPool(): pg.Pool {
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
      // keep raw string
    }

    const useSsl =
      cleanUrl.includes("neon.tech") ||
      cleanUrl.includes("sslmode=require") ||
      nodeEnv === "production";

    pool = new Pool({
      connectionString: cleanUrl,
      max: 8,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 7000,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });

    pool.on("error", (err) => {
      console.error("[Neon Pool Error]", err?.message || err);
    });
  }
  return pool;
}

export async function ensureLuckyDrawSchema(): Promise<void> {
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
            instructions: `Send exact entry fee via Telebirr to ${env.telebirrAccountHolder} (${env.telebirrAccountPhone}), then submit your Telebirr transaction number below.`,
          }),
        ]
      );
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  await schemaInitPromise;
}

export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
  isolation: "READ COMMITTED" | "SERIALIZABLE" = "READ COMMITTED"
): Promise<T> {
  await ensureLuckyDrawSchema();
  const client = await getPool().connect();
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
