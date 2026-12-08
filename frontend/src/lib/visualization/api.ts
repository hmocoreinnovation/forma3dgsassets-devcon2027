/**
 * Visualization datasets stored in ACC (project "ACC Automation Playground", folder 11_CoreInnovationHUB/Visualization).
 * The Hub backend streams them with its app token, so any logged-in Hub user can open them without ACC access of their own.
 */
export const API_BASE = "http://localhost:3001";
const VIZ = `${API_BASE}/api/visualization`;

export type DatasetFile = {
  name: string;
  versionId: string;
  versionNumber?: number;
  size?: number;
  lastModified?: string;
};

export class VizApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", cache: "no-store", ...init });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* body was not JSON */
    }
    throw new VizApiError(res.status, message);
  }
  return res.json() as Promise<T>;
}

export const datasetFileUrl = (dataset: string, name: string) =>
  `${VIZ}/datasets/${encodeURIComponent(dataset)}/files/${encodeURIComponent(name)}`;

export async function listDatasetFiles(dataset: string): Promise<DatasetFile[]> {
  const body = await getJson<{ files: DatasetFile[] }>(`${VIZ}/datasets/${encodeURIComponent(dataset)}/files`);
  return body.files || [];
}

export function getDatasetJson<T>(dataset: string, name: string): Promise<T> {
  return getJson<T>(datasetFileUrl(dataset, name));
}

export type MachineGpu = {
  name: string;
  vendor: "nvidia" | "amd" | "intel" | "other";
  discrete: boolean;
  vramBytes: number | null;
  driver: string | null;
};

export async function getMachineGpus(): Promise<MachineGpu[]> {
  try {
    const body = await getJson<{ gpus: MachineGpu[] }>(`${VIZ}/gpus`);
    return body.gpus || [];
  } catch {
    return [];
  }
}

export type BrowserKey = "edge" | "chrome" | "firefox" | "brave";

export type GpuPreferenceState = {
  supported: boolean;
  browser?: BrowserKey;
  exePath?: string;
  /** Windows per-app setting: 0 = let Windows decide, 1 = power saving, 2 = high performance */
  preference?: number;
  restartRequired?: boolean;
};

export async function getGpuPreference(browser: BrowserKey): Promise<GpuPreferenceState> {
  try {
    return await getJson<GpuPreferenceState>(`${VIZ}/gpu-preference?browser=${browser}`);
  } catch {
    return { supported: false };
  }
}

export function setHighPerformanceGpu(browser: BrowserKey): Promise<GpuPreferenceState> {
  return getJson<GpuPreferenceState>(`${VIZ}/gpu-preference`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ browser }),
  });
}

export function detectBrowser(): { key: BrowserKey | null; label: string } {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return { key: "edge", label: "Microsoft Edge" };
  if (/Firefox\//.test(ua)) return { key: "firefox", label: "Firefox" };
  if ((navigator as any).brave) return { key: "brave", label: "Brave" };
  if (/OPR\//.test(ua)) return { key: null, label: "Opera" };
  if (/Chrome\//.test(ua)) return { key: "chrome", label: "Google Chrome" };
  return { key: null, label: "el navegador" };
}
