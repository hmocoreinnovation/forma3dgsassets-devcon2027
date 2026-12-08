// backend/server.js — Standalone Express server for 3DGS Visualization & Forma Assets v1/v2
import express from "express";
import cors from "cors";
import cookieSession from "cookie-session";
import { PORT, SESSION_SECRET, APS_CLIENT_ID } from "./config.js";
import apsService from "./services/aps.js";
import assetsRouter from "./routes/assets.js";
import visualizationRouter from "./routes/visualization.js";

const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "25mb" }));
app.use(
  cookieSession({
    name: "forma_3dgs_assets_session",
    keys: [SESSION_SECRET],
    maxAge: 24 * 60 * 60 * 1000,
  })
);

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "3dgs-forma-assets-devcon2027",
    apsConfigured: Boolean(APS_CLIENT_ID),
    routes: [
      "/api/auth/login",
      "/api/auth/callback",
      "/api/assets/*",
      "/api/visualization/datasets",
      "/api/visualization/gpus",
    ],
  });
});

app.get("/api/auth/login", (_req, res) => {
  if (!APS_CLIENT_ID) {
    return res.status(400).json({ error: "Set APS_CLIENT_ID and APS_CLIENT_SECRET in .env" });
  }
  res.redirect(apsService.getAuthorizationUrl());
});

app.get("/api/auth/callback", apsService.authCallbackMiddleware, (_req, res) => {
  res.json({ authenticated: true, message: "APS 3LO session initialized." });
});

app.use("/api/assets", assetsRouter);
app.use("/api/visualization", visualizationRouter);

if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  app.listen(PORT, () => {
    console.log(`[3dgs-forma-assets] Listening on http://localhost:${PORT}`);
    console.log(`[3dgs-forma-assets] Health check: http://localhost:${PORT}/api/health`);
  });
}

export default app;
