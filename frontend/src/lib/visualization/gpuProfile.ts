import type { MachineGpu } from "./api";

/**
 * Which graphics card is this browser really drawing with, and which ones does the PC have?
 *
 * Windows browsers (Chrome, Edge, Firefox) draw all WebGL on ONE adapter chosen per process, and on hybrid laptops that is
 * usually the integrated GPU, whatever `powerPreference` the page asks for. So the page reads the adapter it actually got
 * (WEBGL_debug_renderer_info) and compares it with the physical adapters the Hub backend lists (/api/visualization/gpus).
 * A PC with a dedicated card that renders on the integrated one gets a warning and a one-click Windows graphics setting.
 */

export type GpuVendor = "nvidia" | "amd" | "intel" | "apple" | "software" | "other";

export type ActiveGpu = {
  /** cleaned renderer name, e.g. "NVIDIA GeForce RTX 5070 Ti Laptop GPU" */
  name: string;
  raw: string;
  vendor: GpuVendor;
  discrete: boolean;
  webgl2: boolean;
};

export type QualityTier = "alta" | "ligera";

export type GpuProfile = {
  active: ActiveGpu | null;
  machine: MachineGpu[];
  /** the dedicated card of this PC, when it has one */
  dedicated: MachineGpu | null;
  /** VRAM of the adapter in use, when the backend could match it */
  activeVramBytes: number | null;
  /** a dedicated card exists but the browser renders on the integrated or software adapter */
  mismatch: boolean;
  recommended: QualityTier;
  reason: string;
};

const GB = 1024 ** 3;

export function cleanRendererName(raw: string): string {
  let s = raw.trim();
  // Chrome / Edge: "ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 (0x00002F04) Direct3D11 vs_5_0 ps_5_0, D3D11)"
  // Firefox:      "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0), or similar"
  const angle = s.match(/^ANGLE \(([^,]*),\s*(.*)\)(?:,\s*or similar)?$/);
  if (angle) s = angle[2];
  s = s
    .replace(/\s*\(0x[0-9a-f]+\)/gi, "")
    .replace(/\s*Direct3D\d+.*$/i, "")
    .replace(/\s*(OpenGL|Vulkan|Metal).*$/i, "")
    .replace(/,\s*D3D\d+$/i, "")
    .trim();
  return s || raw;
}

export function vendorOfRenderer(raw: string): GpuVendor {
  if (/SwiftShader|llvmpipe|Basic Render|Software/i.test(raw)) return "software";
  if (/NVIDIA|GeForce|Quadro|RTX/i.test(raw)) return "nvidia";
  if (/AMD|Radeon|ATI/i.test(raw)) return "amd";
  if (/Intel/i.test(raw)) return "intel";
  if (/Apple/i.test(raw)) return "apple";
  return "other";
}

/** Same rules as the backend list: integrated Intel / AMD names, everything NVIDIA is dedicated. */
export function isDiscreteName(name: string, vendor: GpuVendor): boolean {
  if (vendor === "nvidia") return true;
  if (vendor === "intel") return /Arc\(TM\) [AB]\d{3}|Arc [AB]\d{3}/i.test(name);
  if (vendor === "amd")
    return !/Radeon\(TM\) Graphics|Radeon Graphics|Vega \d+ Graphics|Radeon\(TM\)? \d{3}M\b|Radeon \d{3}M\b/i.test(name);
  if (vendor === "apple") return /Max|Ultra|Pro/i.test(name);
  return false;
}

/** Opens a throw-away WebGL2 context the way the viewer will (high-performance request) and reads the adapter. */
export function probeActiveGpu(): ActiveGpu | null {
  try {
    const canvas = document.createElement("canvas");
    let gl: WebGL2RenderingContext | WebGLRenderingContext | null = canvas.getContext("webgl2", {
      powerPreference: "high-performance",
    });
    const webgl2 = !!gl;
    if (!gl) gl = canvas.getContext("webgl", { powerPreference: "high-performance" }) as WebGLRenderingContext | null;
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const raw = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    const name = cleanRendererName(raw);
    const vendor = vendorOfRenderer(raw);
    return { name, raw, vendor, discrete: isDiscreteName(name, vendor), webgl2 };
  } catch {
    return null;
  }
}

const norm = (s: string) => s.toLowerCase().replace(/\(r\)|\(tm\)|[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();

function matchMachineGpu(active: ActiveGpu, machine: MachineGpu[]): MachineGpu | null {
  const a = norm(active.name);
  // Firefox reports a nearby model ("or similar"), so fall back to the vendor when the names differ
  return (
    machine.find((g) => norm(g.name) === a) ||
    machine.find((g) => a.includes(norm(g.name)) || norm(g.name).includes(a)) ||
    machine.find((g) => g.vendor === active.vendor && g.discrete === active.discrete) ||
    null
  );
}

export function buildGpuProfile(active: ActiveGpu | null, machine: MachineGpu[]): GpuProfile {
  const dedicated =
    machine.filter((g) => g.discrete).sort((x, y) => (y.vramBytes || 0) - (x.vramBytes || 0))[0] || null;
  const matched = active ? matchMachineGpu(active, machine) : null;
  const activeVramBytes = matched?.vramBytes ?? null;
  const activeIsDedicated = !!active && (active.discrete || !!matched?.discrete);
  const mismatch = !!dedicated && !!active && !activeIsDedicated;

  let recommended: QualityTier = "ligera";
  let reason: string;
  if (!active) {
    reason = "No se pudo leer la tarjeta gráfica; se usa la calidad ligera.";
  } else if (active.vendor === "software") {
    reason = "El navegador dibuja sin aceleración por hardware; se usa la calidad ligera.";
  } else if (!active.webgl2) {
    reason = "El navegador no ofrece WebGL 2; se usa la calidad ligera.";
  } else if (activeIsDedicated) {
    if (activeVramBytes != null && activeVramBytes < 6 * GB) {
      reason = `Tarjeta dedicada con ${(activeVramBytes / GB).toFixed(0)} GB de memoria; se usa la calidad ligera.`;
    } else {
      recommended = "alta";
      reason = "Tarjeta dedicada en uso; calidad alta.";
    }
  } else if (mismatch) {
    reason = `El navegador usa la gráfica integrada aunque este equipo tiene ${dedicated!.name}.`;
  } else {
    reason = "Gráficos integrados; se usa la calidad ligera.";
  }
  return { active, machine, dedicated, activeVramBytes, mismatch, recommended, reason };
}

export function formatVram(bytes: number | null | undefined): string {
  if (!bytes) return "";
  return `${Math.round(bytes / GB)} GB`;
}
