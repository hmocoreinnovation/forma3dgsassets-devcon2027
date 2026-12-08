/**
 * scene.json next to the splat files in ACC ("lecg-3dgs-scene/1"). Positions are Unreal centimetres; the viewer converts
 * them to display metres: ((X - ox) / 100, (Z - oz) / 100, (Y - oy) / 100).
 */
export type Vec3cm = [number, number, number];

export type LayerShow = "always" | "inside" | "outside" | "near";

export type SceneLayer = {
  id: string;
  label: string;
  file: string;
  splats?: number;
  show?: LayerShow;
  visible?: boolean;
};

export type SceneTier = {
  label: string;
  detail?: string;
  layers: SceneLayer[];
};

export type SceneLabel = {
  text: string;
  sub?: string;
  at: Vec3cm;
  where?: "inside" | "outside" | "always";
  max_m?: number;
};

export type SceneView = {
  label: string;
  cam: Vec3cm;
  look: Vec3cm;
  note?: string;
  fly?: number;
  hold?: number;
};

export type SceneEnvelope = {
  x: [number, number];
  y: [number, number];
  ridge_y: number;
  ridge_z: number;
  slope: number;
  near_cm?: number;
  near_z_cm?: number;
};

export type SplatScene = {
  format: string;
  title: string;
  subtitle?: string;
  pipeline?: string;
  testedOn?: string;
  origin_cm: Vec3cm;
  turnZ?: number;
  background?: [number, number, number];
  background_inside?: [number, number, number];
  speed?: number;
  fov?: number;
  start?: string;
  envelope?: SceneEnvelope;
  tiers: Record<string, SceneTier>;
  labels?: SceneLabel[];
  views: SceneView[];
};

/** Where the camera is relative to the building envelope (gable roof), in Unreal cm. */
export function cameraZone(env: SceneEnvelope | undefined, x: number, y: number, z: number) {
  if (!env) return { inside: false, near: true };
  const roof = env.ridge_z - env.slope * Math.abs(y - env.ridge_y);
  const inXY = x > env.x[0] && x < env.x[1] && y > env.y[0] && y < env.y[1];
  const dx = Math.max(env.x[0] - x, 0, x - env.x[1]);
  const dy = Math.max(env.y[0] - y, 0, y - env.y[1]);
  return {
    inside: inXY && z < roof,
    near: Math.hypot(dx, dy) < (env.near_cm || 4000) && z < (env.near_z_cm || 2500),
  };
}

export function layerWanted(show: LayerShow | undefined, zone: { inside: boolean; near: boolean }) {
  const s = show || "always";
  return s === "always" || (s === "inside" && zone.inside) || (s === "outside" && !zone.inside) || (s === "near" && (zone.inside || zone.near));
}
