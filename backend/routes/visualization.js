import express from "express";
import https from "https";
import { execFile } from "child_process";
import {
  listDatasets,
  listDatasetFiles,
  findDatasetFile,
  signedDownloadUrl,
} from "../services/visualizationAccService.js";

/**
 * /api/visualization — data for the Visualization modules (Visualizador 3DGS, Secuencia Constructiva).
 *
 *   GET /datasets                         dataset folder names under ACC 11_CoreInnovationHUB/Visualization
 *   GET /datasets/:dataset/files          tip versions of the files in one dataset (name, versionId, size, ...)
 *   GET /datasets/:dataset/files/:name    streams one file from ACC (Content-Length kept for progress bars;
 *                                         ETag = ACC version id, so the browser cache can key on it)
 *   GET /gpus                             physical display adapters of this PC (name, vendor, VRAM)
 *
 * The page decides quality and warns when the browser renders on the integrated GPU while a discrete one exists.
 */
const router = express.Router();

// Same session guard as EXDIS: the backend listens on every interface, so only logged-in Hub users may stream.
router.use((req, res, next) => {
  if (!req.session || !req.session.tokens) return res.status(401).json({ error: "No autenticado" });
  next();
});

function fail(res, err, fallback) {
  const status = err?.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 502;
  if (!res.headersSent) res.status(status).json({ error: err?.message || fallback });
}

router.get("/datasets", async (req, res) => {
  try {
    res.json({ datasets: await listDatasets() });
  } catch (err) {
    console.error("[VISUALIZATION] datasets:", err.message);
    fail(res, err, "No se pudo leer la carpeta de visualización en ACC");
  }
});

router.get("/datasets/:dataset/files", async (req, res) => {
  try {
    res.json({ dataset: req.params.dataset, files: await listDatasetFiles(req.params.dataset) });
  } catch (err) {
    console.error("[VISUALIZATION] files:", err.message);
    fail(res, err, "No se pudo leer el modelo en ACC");
  }
});

const MIME = {
  ".json": "application/json; charset=utf-8",
  ".ply": "application/octet-stream",
  ".sog": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".gz": "application/gzip",
  ".jpg": "image/jpeg",
  ".png": "image/png",
};

router.get("/datasets/:dataset/files/:name", async (req, res) => {
  try {
    const file = await findDatasetFile(req.params.dataset, req.params.name);
    const etag = `"${file.versionId || file.itemId}"`;
    if (req.headers["if-none-match"] === etag) return res.status(304).end();
    const url = await signedDownloadUrl(file.storageId);
    const upstream = https.get(url, (s3) => {
      if (s3.statusCode !== 200) {
        s3.resume();
        return fail(res, { statusCode: 502, message: `ACC respondió ${s3.statusCode} al descargar ${file.name}` });
      }
      const ext = (file.name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
      res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
      if (s3.headers["content-length"]) res.setHeader("Content-Length", s3.headers["content-length"]);
      res.setHeader("ETag", etag);
      res.setHeader("X-Acc-Version", String(file.versionNumber ?? ""));
      res.setHeader("Cache-Control", "no-cache");
      s3.pipe(res);
    });
    upstream.on("error", (e) => {
      console.error("[VISUALIZATION] stream:", e.message);
      fail(res, { statusCode: 502, message: "No se pudo descargar el archivo desde ACC" });
    });
    req.on("close", () => upstream.destroy());
  } catch (err) {
    console.error("[VISUALIZATION] file:", err.message);
    fail(res, err, "No se pudo leer el archivo en ACC");
  }
});

// ---------------------------------------------------------------- GPUs of this PC
// Chrome and Edge on Windows render the whole browser on ONE adapter and ignore WebGL/WebGPU powerPreference, so the
// page compares the adapter it got (WEBGL_debug_renderer_info) with the adapters the machine has. WMI caps AdapterRAM
// at 4 GB, so VRAM comes from the display class key (HardwareInformation.qwMemorySize), readable without elevation.
const GPU_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$mem = @{}
Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  if ($p.MatchingDeviceId -and $p.'HardwareInformation.qwMemorySize') { $mem[$p.DriverDesc] = [int64]$p.'HardwareInformation.qwMemorySize' }
}
Get-CimInstance Win32_VideoController | Where-Object { $_.PNPDeviceID -like 'PCI\\*' } | ForEach-Object {
  [pscustomobject]@{ name = $_.Name; driver = $_.DriverVersion; pnp = $_.PNPDeviceID; vram = $(if ($mem[$_.Name]) { $mem[$_.Name] } else { [int64]$_.AdapterRAM }) }
} | ConvertTo-Json -Compress
`;
let gpuCache = null;
function vendorOf(pnp, name) {
  const id = (String(pnp).match(/VEN_([0-9A-F]{4})/i) || [])[1]?.toUpperCase();
  if (id === "10DE" || /nvidia/i.test(name)) return "nvidia";
  if (id === "1002" || /amd|radeon/i.test(name)) return "amd";
  if (id === "8086" || /intel/i.test(name)) return "intel";
  return "other";
}
function readGpus() {
  if (gpuCache) return Promise.resolve(gpuCache);
  if (process.platform !== "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", GPU_SCRIPT],
      { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        let list = [];
        try {
          const parsed = JSON.parse(String(stdout || "").trim() || "[]");
          list = (Array.isArray(parsed) ? parsed : [parsed]).map((g) => {
            const vendor = vendorOf(g.pnp, g.name);
            // Intel Arc A/B-series cards are discrete; every other Intel adapter, AMD "Radeon(TM) Graphics" and Radeon 7x0M/8x0M are integrated
            const discrete = vendor === "nvidia" || (vendor === "amd" && !/Radeon\(TM\) Graphics|Vega \d+ Graphics|Radeon Graphics$|Radeon(?:\(TM\))? \d{3}M\b/i.test(g.name)) || (vendor === "intel" && /Arc\(TM\) [AB]\d{3}/i.test(g.name));
            return { name: g.name, vendor, discrete, vramBytes: Number(g.vram) || null, driver: g.driver || null };
          });
        } catch {
          list = [];
        }
        if (!err) gpuCache = list;
        resolve(list);
      }
    );
  });
}

router.get("/gpus", async (req, res) => {
  try {
    res.json({ gpus: await readGpus() });
  } catch (err) {
    res.json({ gpus: [], error: err.message });
  }
});

/*
 * Windows per-app graphics preference (Settings > System > Display > Graphics), the same value that page writes:
 * HKCU\Software\Microsoft\DirectX\UserGpuPreferences, value name = browser exe path, data "GpuPreference=2;" (high performance).
 * Chrome, Edge and Firefox all pick their GPU per process, so this is the one switch that moves WebGL to the discrete card.
 * It is per user (no admin) and takes effect after the browser is fully closed and reopened.
 */
const BROWSER_EXES = { edge: "msedge.exe", chrome: "chrome.exe", firefox: "firefox.exe", brave: "brave.exe" };
const GPU_PREF_KEY = "HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences";

function runReg(args) {
  return new Promise((resolve) => {
    execFile("reg.exe", args, { timeout: 10000, windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout || "") }));
  });
}

async function browserExePath(browser) {
  const exe = BROWSER_EXES[browser];
  if (!exe) return null;
  const roots = ["HKCU", "HKLM", "HKLM\\SOFTWARE\\WOW6432Node"].map((r) => (r.includes("SOFTWARE") ? r : `${r}\\SOFTWARE`));
  for (const root of roots) {
    const { ok, out } = await runReg(["query", `${root}\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, "/ve"]);
    const m = ok && out.match(/REG_(?:EXPAND_)?SZ\s+(.+\.exe)\s*$/im);
    if (m) return m[1].trim().replace(/^"|"$/g, "");
  }
  return null;
}

async function readGpuPreferenceData(exePath) {
  const { ok, out } = await runReg(["query", GPU_PREF_KEY, "/v", exePath]);
  if (!ok) return ""; // no entry = "let Windows decide" (usually the power-saving GPU on laptops)
  const m = out.match(/REG_SZ\s+(.*)$/im);
  return m ? m[1].trim() : "";
}

async function readGpuPreference(exePath) {
  const m = (await readGpuPreferenceData(exePath)).match(/GpuPreference=(\d)/);
  return m ? Number(m[1]) : 0;
}

router.get("/gpu-preference", async (req, res) => {
  const browser = String(req.query.browser || "");
  if (process.platform !== "win32" || !BROWSER_EXES[browser]) return res.json({ supported: false });
  const exePath = await browserExePath(browser);
  if (!exePath) return res.json({ supported: false });
  res.json({ supported: true, browser, exePath, preference: await readGpuPreference(exePath) });
});

router.post("/gpu-preference", async (req, res) => {
  const browser = String(req.body?.browser || "");
  if (process.platform !== "win32" || !BROWSER_EXES[browser]) return res.status(400).json({ error: "Navegador no soportado" });
  const exePath = await browserExePath(browser);
  if (!exePath) return res.status(404).json({ error: "No se encontró el ejecutable del navegador" });
  // Keep any other per-app flags Windows stored in the same value (e.g. SwapEffectUpgradeEnable=1;)
  const current = await readGpuPreferenceData(exePath);
  const others = current.split(";").map((s) => s.trim()).filter((s) => s && !/^GpuPreference=/i.test(s));
  const data = [...others, "GpuPreference=2"].join(";") + ";";
  const { ok } = await runReg(["add", GPU_PREF_KEY, "/v", exePath, "/t", "REG_SZ", "/d", data, "/f"]);
  if (!ok) return res.status(500).json({ error: "No se pudo guardar la preferencia de GPU" });
  res.json({ supported: true, browser, exePath, preference: await readGpuPreference(exePath), restartRequired: true });
});

export default router;
