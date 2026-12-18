import express from "express";
import { getClientIp, getEnvConfig } from "./config";
import { registerAuthRoutes } from "./auth";
import { registerApiRoutes } from "./routes";
import { processVerifyEtWebhookEvent, verifyWebhookSignature } from "./verifyEt";
import { runEncryptedFirebaseBackup } from "./backupService";
import { ensureLuckyDrawSchema } from "./db";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    next();
  });

  // Verify.et Webhook MUST inspect exact raw bytes BEFORE express.json() parses the body
  app.post(
    "/api/webhooks/verify-et",
    express.raw({ type: "application/json", limit: "2mb" }),
    async (req, res) => {
      try {
        const isTestPing = String(req.header("X-Webhook-Test") || "").toLowerCase() === "true";
        const timestamp = req.header("X-Webhook-Timestamp") || "";
        const signature = req.header("X-Webhook-Signature") || "";
        const eventId = req.header("X-Webhook-Event-Id") || "";
        const eventType = req.header("X-Webhook-Event") || "verification.completed";

        const rawBody = Buffer.isBuffer(req.body)
          ? req.body.toString("utf8")
          : typeof req.body === "string"
          ? req.body
          : JSON.stringify(req.body || {});

        if (isTestPing && !signature) {
          return res.status(204).send();
        }

        const sigCheck = verifyWebhookSignature({
          timestampHeader: timestamp,
          signatureHeader: signature,
          rawBody,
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
          ip: getClientIp(req.headers, req.socket.remoteAddress),
        });

        return res.status(204).send();
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || "Webhook processing error" });
      }
    }
  );

  // Automated Encrypted Backup Cron Endpoint
  app.all("/api/cron/backup", async (req, res) => {
    const { cronSecret } = getEnvConfig();
    const authHeader = String(req.headers.authorization || "");
    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return res.status(401).json({ error: "Unauthorized cron invocation" });
    }
    const result = await runEncryptedFirebaseBackup({
      triggerType: "cron",
      actorName: "Vercel Cron Scheduler",
      ip: getClientIp(req.headers, req.socket.remoteAddress),
    });
    return res.status(result.status === "completed" ? 200 : 500).json(result);
  });

  app.use(express.json({ limit: "4mb" }));

  registerAuthRoutes(app);
  registerApiRoutes(app);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });

  return app;
}
