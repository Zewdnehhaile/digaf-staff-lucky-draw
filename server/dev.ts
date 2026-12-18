import "dotenv/config";
import path from "node:path";
import express from "express";
import { createServer as createViteServer } from "vite";
import { createApp } from "./app";
import { getEnvConfig } from "./config";

async function startServer() {
  const { port, nodeEnv } = getEnvConfig();
  const app = createApp();

  if (nodeEnv !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const clientDir = path.resolve(process.cwd(), "dist/client");
    app.use(express.static(clientDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(clientDir, "index.html"));
    });
  }

  app.listen(port, "0.0.0.0", () => {
    console.log(`[Digaf Staff Lucky Draw] Server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error("[Server Boot Error]", err);
  process.exit(1);
});
