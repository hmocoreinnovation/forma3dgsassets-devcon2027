import https from "https";
import apsService from "./aps.js";

/**
 * Visualization — read-only ACC file source for the Visualization modules (Visualizador 3DGS, Secuencia Constructiva).
 *
 * Large viewer payloads (Gaussian splats, baked construction sequences) live in ACC Docs, not in the installer:
 *   ACC-Automation Playground · Project Files / 11_CoreInnovationHUB / Visualization / <dataset folder>
 * Each dataset folder holds a scene.json (or sequence.json) manifest plus the binary files it names. Publishing a new
 * model = uploading a new version in ACC; the Hub always serves the tip version.
 *
 * Access uses the Hub app token (2-legged, same as EXDIS), so every Hub user can open the models without being a member
 * of the ACC project. Only folders under the Visualization root, addressed by NAME, are served: callers can never pass
 * an arbitrary folder or item URN, so this cannot become a general ACC proxy.
 */
export const VISUALIZATION_ACC = {
  projectId: process.env.VISUALIZATION_ACC_PROJECT_ID || process.env.VISUALIZATION_ACC_PROJECT_ID || "b.00000000-0000-0000-0000-000000000000",
  hubFolderUrn: process.env.VISUALIZATION_ACC_PARENT_FOLDER || process.env.VISUALIZATION_ACC_PARENT_FOLDER || "urn:adsk.wipprod:fs.folder:co.REPLACE_WITH_YOUR_FOLDER_ID",
  rootName: process.env.VISUALIZATION_ACC_ROOT_NAME || "Visualization",
};

const SAFE_SEGMENT = /^[\p{L}\p{N} ._()\-·]{1,120}$/u;
const LIST_TTL_MS = 60 * 1000;
const listCache = new Map(); // folderUrn -> { at, entries }
const childCache = new Map(); // parentUrn/name -> { at, urn }

function requestJson(method, path, token) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { method, host: "developer.api.autodesk.com", path, headers: { Authorization: `Bearer ${token}` } },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let body = null;
          try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
          resolve({ status: res.statusCode, body, raw });
        });
      }
    );
    req.setTimeout(30000, () => req.destroy(new Error("ACC request timed out")));
    req.on("error", reject);
    req.end();
  });
}

const same = (a, b) => String(a || "").normalize("NFC").toLowerCase() === String(b || "").normalize("NFC").toLowerCase();

export function isSafeSegment(segment) {
  return typeof segment === "string" && SAFE_SEGMENT.test(segment) && segment !== "." && segment !== "..";
}

async function listFolder(folderUrn) {
  const hit = listCache.get(folderUrn);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.entries;
  const token = await apsService.get2LO();
  const entries = [];
  let next = `/data/v1/projects/${encodeURIComponent(VISUALIZATION_ACC.projectId)}/folders/${encodeURIComponent(folderUrn)}/contents?page[limit]=200`;
  for (let page = 0; next && page < 20; page++) {
    const res = await requestJson("GET", next, token);
    if (res.status < 200 || res.status >= 300) {
      const err = new Error(`ACC respondió ${res.status} al leer la carpeta de visualización`);
      err.statusCode = res.status === 404 ? 404 : 502;
      throw err;
    }
    const included = new Map((res.body?.included || []).map((v) => [v.id, v]));
    for (const d of res.body?.data || []) {
      const name = d.attributes?.displayName || d.attributes?.name || "";
      if (d.type === "folders") {
        entries.push({ kind: "folder", name, id: d.id });
        continue;
      }
      if (d.type !== "items") continue;
      const tipId = d.relationships?.tip?.data?.id;
      const tip = included.get(tipId);
      entries.push({
        kind: "file",
        name,
        itemId: d.id,
        versionId: tipId || null,
        versionNumber: tip?.attributes?.versionNumber ?? null,
        size: tip?.attributes?.storageSize ?? null,
        lastModified: tip?.attributes?.lastModifiedTime || d.attributes?.lastModifiedTime || null,
        storageId: tip?.relationships?.storage?.data?.id || null,
      });
    }
    const href = res.body?.links?.next?.href;
    next = href ? new URL(href).pathname + new URL(href).search : null;
  }
  listCache.set(folderUrn, { at: Date.now(), entries });
  return entries;
}

async function childFolder(parentUrn, name) {
  const key = `${parentUrn}/${name.normalize("NFC").toLowerCase()}`;
  const hit = childCache.get(key);
  if (hit && Date.now() - hit.at < LIST_TTL_MS * 10) return hit.urn;
  const found = (await listFolder(parentUrn)).find((e) => e.kind === "folder" && same(e.name, name));
  if (!found) {
    const err = new Error(`No existe la carpeta "${name}" en ACC`);
    err.statusCode = 404;
    throw err;
  }
  childCache.set(key, { at: Date.now(), urn: found.id });
  return found.id;
}

/** Resolves "<dataset>" (one or more safe segments under the Visualization root) to its ACC folder URN. */
export async function resolveDatasetFolder(datasetPath) {
  const segments = String(datasetPath || "").split("/").filter(Boolean);
  if (!segments.length || segments.length > 4 || !segments.every(isSafeSegment)) {
    const err = new Error("Ruta de visualización inválida");
    err.statusCode = 400;
    throw err;
  }
  let urn = await childFolder(VISUALIZATION_ACC.hubFolderUrn, VISUALIZATION_ACC.rootName);
  for (const seg of segments) urn = await childFolder(urn, seg);
  return urn;
}

/** Dataset folders directly under the Visualization root (for the gallery). */
export async function listDatasets() {
  const root = await childFolder(VISUALIZATION_ACC.hubFolderUrn, VISUALIZATION_ACC.rootName);
  return (await listFolder(root)).filter((e) => e.kind === "folder").map((e) => e.name);
}

/** Files of one dataset folder, tip versions only (no storage ids leave the backend). */
export async function listDatasetFiles(datasetPath) {
  const urn = await resolveDatasetFolder(datasetPath);
  return (await listFolder(urn))
    .filter((e) => e.kind === "file")
    .map(({ storageId, ...rest }) => rest);
}

/** The tip version of one named file in a dataset folder, with its storage id (backend use only). */
export async function findDatasetFile(datasetPath, fileName) {
  if (!isSafeSegment(fileName)) {
    const err = new Error("Nombre de archivo inválido");
    err.statusCode = 400;
    throw err;
  }
  const urn = await resolveDatasetFolder(datasetPath);
  const file = (await listFolder(urn)).find((e) => e.kind === "file" && same(e.name, fileName));
  if (!file?.storageId) {
    const err = new Error(`No existe "${fileName}" en la carpeta de ACC`);
    err.statusCode = 404;
    throw err;
  }
  return file;
}

/** A short-lived signed S3 URL for a storage object (never sent to the browser). */
export async function signedDownloadUrl(storageId) {
  const match = String(storageId || "").match(/^urn:adsk\.objects:os\.object:([^/]+)\/(.+)$/);
  if (!match) throw new Error("Objeto de ACC inválido");
  const token = await apsService.get2LO();
  const res = await requestJson(
    "GET",
    `/oss/v2/buckets/${encodeURIComponent(match[1])}/objects/${encodeURIComponent(match[2])}/signeds3download?minutesExpiration=30`,
    token
  );
  if (res.status !== 200 || !res.body?.url) throw new Error(`ACC no entregó la URL de descarga (${res.status})`);
  return res.body.url;
}
