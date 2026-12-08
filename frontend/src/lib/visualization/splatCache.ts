/**
 * Local copy of large visualization files (splats of 40-180 MB each) in the browser's Cache Storage.
 *
 * Each entry is keyed by the ACC version id, so a new version uploaded to ACC is downloaded once and the old copy deleted.
 * The download is split in two (tee): one branch goes to the viewer while the other is written to the cache, so the first
 * open costs no extra time. Any cache failure (quota, private window) just means the file is downloaded again next time.
 */
const CACHE_NAME = "hub-visualization-v1";
const KEY_ROOT = "/__hub-visualization-cache/";

export type CachedFetchResult = {
  response: Response;
  fromCache: boolean;
};

const cacheAvailable = () => typeof caches !== "undefined" && window.isSecureContext;

const keyPrefix = (dataset: string, name: string) =>
  `${location.origin}${KEY_ROOT}${encodeURIComponent(dataset)}/${encodeURIComponent(name)}`;

const keyFor = (dataset: string, name: string, versionId: string) =>
  `${keyPrefix(dataset, name)}?v=${encodeURIComponent(versionId)}`;

export async function fetchDatasetFile(
  url: string,
  dataset: string,
  name: string,
  versionId: string | null,
  signal?: AbortSignal
): Promise<CachedFetchResult> {
  const useCache = cacheAvailable() && !!versionId;
  const cache = useCache ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const key = versionId ? keyFor(dataset, name, versionId) : "";

  if (cache) {
    const hit = await cache.match(key).catch(() => undefined);
    if (hit && hit.body) return { response: hit, fromCache: true };
  }

  // no-store: the Cache Storage copy is the only local copy, the HTTP cache would hold the same 180 MB twice
  const res = await fetch(url, { credentials: "include", cache: "no-store", signal });
  if (!res.ok || !res.body) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* not JSON */
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  if (!cache) return { response: res, fromCache: false };

  const headers = new Headers();
  for (const h of ["content-type", "content-length", "etag", "x-acc-version"]) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  const [toViewer, toCache] = res.body.tee();
  cache
    .put(key, new Response(toCache, { status: 200, headers }))
    .then(() => pruneOldVersions(cache, dataset, name, key))
    .catch((err) => console.warn(`[3DGS] could not keep a local copy of ${name}:`, err?.message || err));
  return { response: new Response(toViewer, { status: 200, headers }), fromCache: false };
}

async function pruneOldVersions(cache: Cache, dataset: string, name: string, keep: string) {
  const prefix = keyPrefix(dataset, name) + "?";
  for (const req of await cache.keys()) {
    if (req.url.startsWith(prefix) && req.url !== keep) await cache.delete(req);
  }
}

/** Bytes held by the Hub's visualization cache, for the "clear local copy" control. */
export async function cachedBytes(): Promise<number> {
  if (!cacheAvailable()) return 0;
  const cache = await caches.open(CACHE_NAME);
  let total = 0;
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    total += Number(res?.headers.get("content-length") || 0);
  }
  return total;
}

export async function clearVisualizationCache(): Promise<void> {
  if (cacheAvailable()) await caches.delete(CACHE_NAME);
}
