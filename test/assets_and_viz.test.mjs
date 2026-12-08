import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("real production assets.js and visualization ACC streamer are present and sanitized", () => {
  const assets = fs.readFileSync(path.join(repoRoot, "backend/routes/assets.js"), "utf-8");
  const viz = fs.readFileSync(path.join(repoRoot, "backend/routes/visualization.js"), "utf-8");
  const svc = fs.readFileSync(path.join(repoRoot, "backend/services/visualizationAccService.js"), "utf-8");

  assert.match(assets, /construction\/assets\/v2/);
  assert.match(assets, /Promise\.allSettled/);
  assert.match(viz, /\/datasets\/:dataset\/files/);
  assert.match(svc, /SAFE_SEGMENT/);
  assert.match(svc, /process\.env\.VISUALIZATION_ACC_PROJECT_ID/);
  assert.doesNotMatch(svc, /github_pat_|ghp_|@hermosillo\.com/i);
});

test("real React 3DGS SplatViewer and Assets UI modules are present", () => {
  assert.ok(fs.existsSync(path.join(repoRoot, "frontend/src/pages/Assets.tsx")));
  assert.ok(fs.existsSync(path.join(repoRoot, "frontend/src/pages/ThreeDGS.tsx")));
  assert.ok(fs.existsSync(path.join(repoRoot, "frontend/src/components/visualization/SplatViewer.tsx")));
  assert.ok(fs.existsSync(path.join(repoRoot, "frontend/src/lib/visualization/splatScene.ts")));
});
