import * as THREE from "three";

export interface LiveSequenceItem {
  dbId: number;
  name: string;
  category: string;
  mark: string;
  customSeq: string;
  typeName: string;
  level: string;
  height: number; // meters
  minZ: number; // meters
  stage: number;
  rank: number;
}

export interface LiveSequenceStep {
  label: string;
  structuralLabel: string;
  dbIds: number[];
  visibleCount: number;
}

export interface LiveSequencePlan {
  steps: LiveSequenceStep[];
  included: number;
}

export interface LiveSequenceWorld {
  items: LiveSequenceItem[];
  byDbId: Map<number, LiveSequenceItem>;
  categories: Map<string, LiveSequenceItem[]>;
  plans: Map<string, LiveSequencePlan>;
  steps: LiveSequenceStep[];
  mode: string;
  included: number;
  allDbIds: number[];
  customParamName: string;
  customParamCount: number;
  markCount: number;
  baseElevation: number;
  /** Trimmed (5th-95th percentile) LMV world-unit bounding box for reliable camera framing (ignores distant survey/site outliers). */
  coreLmvBounds: { min: [number, number, number]; max: [number, number, number] } | null;
}

export const LIVE_SEQUENCE_PRESETS: { value: string; label: string; title: string }[] = [
  {
    value: "automatic",
    label: "Automática",
    title: "Orden constructivo inferido por etapa (cimentación → estructura → muros → acabados), elevación y Mark.",
  },
  {
    value: "mark",
    label: "Parámetro 4D / Mark",
    title: "Agrupa por el parámetro 4D configurado o el Mark de instancia publicado en Revit, en orden natural.",
  },
  {
    value: "typeName",
    label: "Nombre de tipo",
    title: "Agrupa por el Type Name publicado en Revit, en orden natural.",
  },
  {
    value: "height",
    label: "Altura del elemento",
    title: "Altura del elemento en metros, del más bajo al más alto.",
  },
  {
    value: "elevation",
    label: "Elevación de base",
    title: "Elevación inferior en franjas de 1 m sobre el punto más bajo del modelo.",
  },
  {
    value: "category",
    label: "Categoría",
    title: "Un paso por categoría de Revit, en orden de etapa constructiva y luego por nombre.",
  },
];

const naturalCompare = new Intl.Collator("es", { numeric: true, sensitivity: "base" }).compare;

/** Clean Revit category string (strip leading "Revit " prefix if present). */
function normalizeCategory(raw: string): string {
  const s = String(raw || "").trim().replace(/^Revit\s+/i, "");
  return s || "Otros";
}

/** Constructive stage priority (lower = built earlier). Supports English and Spanish Revit category names. */
function stageForCategory(cat: string): { stage: number; label: string } {
  const c = cat.toLowerCase();
  if (/topograph|topograf|site|emplazamiento|pad|excav|mass|masa/.test(c)) {
    return { stage: 1, label: "Terreno y emplazamiento" };
  }
  if (/foundation|cimentaci|footing|zapata|pile|pilote|substructure/.test(c)) {
    return { stage: 2, label: "Cimentación" };
  }
  if (/structural column|pilar estructural|columna estructural|rebar|armadura|structural connection/.test(c)) {
    return { stage: 3, label: "Columnas y pilares" };
  }
  if (/structural framing|armazón estructural|beam|viga|truss|cercha|joist|brace/.test(c)) {
    return { stage: 4, label: "Estructura y marcos" };
  }
  if (/floor|suelo|slab|losa|deck/.test(c)) {
    return { stage: 5, label: "Losas y pisos" };
  }
  if (/wall|muro|pared|column|pilar/.test(c) && !/curtain|cortina/.test(c)) {
    return { stage: 6, label: "Muros y envolvente" };
  }
  if (/stair|escalera|ramp|rampa|railing|barandilla/.test(c)) {
    return { stage: 7, label: "Circulación vertical" };
  }
  if (/roof|cubierta|techo exterior|fascia|gutter/.test(c)) {
    return { stage: 8, label: "Cubierta" };
  }
  if (/curtain|cortina|mullion|montante|window|ventana|door|puerta|opening|hueco/.test(c)) {
    return { stage: 9, label: "Fachada y vanos" };
  }
  if (/ceiling|techo|plafón|falso techo/.test(c)) {
    return { stage: 10, label: "Plafones" };
  }
  if (/duct|conducto|pipe|tuber|conduit|tubo|cable|bandeja|mechanical|mecánic|electrical|eléctric|plumbing|fontaner|sprinkler|rociador|lighting|luminaria|fire|hvac/.test(c)) {
    return { stage: 11, label: "Instalaciones MEP" };
  }
  if (/furniture|mobiliario|casework|mueble|specialty|especial|equipment|equipo|planting|vegetaci|entourage|parking|estacionamiento/.test(c)) {
    return { stage: 12, label: "Equipamiento y acabados" };
  }
  return { stage: 10, label: "Elementos generales" };
}

/** Convert LMV model units to meters (Revit SVF2 models are typically in feet). */
function getModelUnitScaleToMeters(model: any): number {
  try {
    const unit = String(model?.getUnitString?.() || "").toLowerCase();
    if (unit === "m" || unit === "meter" || unit === "meters") return 1;
    if (unit === "mm" || unit === "millimeter" || unit === "millimeters") return 0.001;
    if (unit === "cm" || unit === "centimeter" || unit === "centimeters") return 0.01;
    if (unit === "in" || unit === "inch" || unit === "inches") return 0.0254;
    if (unit === "ft" || unit === "foot" || unit === "feet" || unit === "ft-and-fractional-in") return 0.3048;
  } catch {
    // ignore
  }
  return 0.3048; // Revit default internal unit is feet
}

function getBulkPropsBatch(model: any, dbIds: number[], propFilter: string[]): Promise<any[]> {
  return new Promise((resolve) => {
    if (!dbIds.length) return resolve([]);
    const onSuccess = (results: any[]) => resolve(results || []);
    const onError = () => resolve([]);
    if (typeof model.getBulkProperties2 === "function") {
      model.getBulkProperties2(dbIds, { propFilter, ignoreHidden: false }, onSuccess, onError);
    } else if (typeof model.getBulkProperties === "function") {
      model.getBulkProperties(dbIds, propFilter, onSuccess, onError);
    } else {
      resolve([]);
    }
  });
}

function buildStepsFromGroups(
  groups: [string, string, LiveSequenceItem[]][]
): LiveSequencePlan {
  const steps: LiveSequenceStep[] = [];
  let visibleCount = 0;
  for (const [label, structuralLabel, items] of groups) {
    if (!items.length) continue;
    const dbIds = items.map((i) => i.dbId);
    visibleCount += dbIds.length;
    steps.push({ label, structuralLabel, dbIds, visibleCount });
  }
  return { steps, included: visibleCount };
}

/**
 * Inspects a live loaded APS Viewer model (any .RVT from ACC), reads its element tree,
 * world bounding boxes, and Revit properties, and builds all 6 construction sequence presets automatically.
 */
export async function extractLiveSequenceWorld(
  model: any,
  customSequenceParam = "HRM_Secuencia_Construccion",
  onProgress?: (msg: string) => void
): Promise<LiveSequenceWorld> {
  onProgress?.("Leyendo jerarquía de elementos del modelo Revit…");
  const it = model.getInstanceTree();
  const fragList = model.getFragmentList();
  const unitScale = getModelUnitScaleToMeters(model);

  const leafDbIds: number[] = [];
  const boxMap = new Map<number, { minZ: number; maxZ: number }>();
  const lmvBoxes: [number, number, number, number, number, number][] = [];

  if (it) {
    const rootId = it.getRootId();
    const tmpBox = new Float32Array(6);

    const visit = (nodeId: number) => {
      const childCount = it.getChildCount(nodeId);
      if (childCount === 0) {
        let hasFrag = false;
        it.enumNodeFragments(
          nodeId,
          () => {
            hasFrag = true;
          },
          false
        );
        if (hasFrag) {
          leafDbIds.push(nodeId);
          it.getNodeBox(nodeId, tmpBox);
          if (
            Number.isFinite(tmpBox[0]) &&
            Number.isFinite(tmpBox[2]) &&
            Number.isFinite(tmpBox[3]) &&
            Number.isFinite(tmpBox[5]) &&
            tmpBox[3] >= tmpBox[0]
          ) {
            boxMap.set(nodeId, {
              minZ: tmpBox[2] * unitScale,
              maxZ: tmpBox[5] * unitScale,
            });
            lmvBoxes.push([tmpBox[0], tmpBox[1], tmpBox[2], tmpBox[3], tmpBox[4], tmpBox[5]]);
          }
        }
      } else {
        it.enumNodeChildren(nodeId, (childId: number) => visit(childId), false);
      }
    };
    visit(rootId);
  } else if (fragList) {
    // Fallback if instance tree is unavailable: collect unique dbIds from fragments
    const seen = new Set<number>();
    const count = fragList.getCount();
    const box = new THREE.Box3();
    for (let f = 0; f < count; f++) {
      const dbId = fragList.getObjectId(f);
      if (dbId > 0) {
        seen.add(dbId);
        fragList.getWorldBounds(f, box);
        if (!box.isEmpty()) {
          const cur = boxMap.get(dbId);
          const minZ = box.min.z * unitScale;
          const maxZ = box.max.z * unitScale;
          if (!cur) boxMap.set(dbId, { minZ, maxZ });
          else {
            cur.minZ = Math.min(cur.minZ, minZ);
            cur.maxZ = Math.max(cur.maxZ, maxZ);
          }
          lmvBoxes.push([box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z]);
        }
      }
    }
    leafDbIds.push(...seen);
  }

  // Compute trimmed core bounding box (2nd-98th percentile of element centers) so distant survey points never break camera framing
  let coreLmvBounds: { min: [number, number, number]; max: [number, number, number] } | null = null;
  if (lmvBoxes.length > 0) {
    const xs = lmvBoxes.map((b) => (b[0] + b[3]) * 0.5).sort((a, b) => a - b);
    const ys = lmvBoxes.map((b) => (b[1] + b[4]) * 0.5).sort((a, b) => a - b);
    const zs = lmvBoxes.map((b) => (b[2] + b[5]) * 0.5).sort((a, b) => a - b);
    const lo = Math.floor(lmvBoxes.length * 0.02);
    const hi = Math.min(lmvBoxes.length - 1, Math.floor(lmvBoxes.length * 0.98));
    const padX = Math.max(5, (xs[hi] - xs[lo]) * 0.15);
    const padY = Math.max(5, (ys[hi] - ys[lo]) * 0.15);
    const padZ = Math.max(5, (zs[hi] - zs[lo]) * 0.15);
    const xLo = xs[lo] - padX;
    const xHi = xs[hi] + padX;
    const yLo = ys[lo] - padY;
    const yHi = ys[hi] + padY;
    const zLo = zs[lo] - padZ;
    const zHi = zs[hi] + padZ;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const b of lmvBoxes) {
      const cx = (b[0] + b[3]) * 0.5;
      const cy = (b[1] + b[4]) * 0.5;
      const cz = (b[2] + b[5]) * 0.5;
      if (cx >= xLo && cx <= xHi && cy >= yLo && cy <= yHi && cz >= zLo && cz <= zHi) {
        if (b[0] < minX) minX = b[0];
        if (b[1] < minY) minY = b[1];
        if (b[2] < minZ) minZ = b[2];
        if (b[3] > maxX) maxX = b[3];
        if (b[4] > maxY) maxY = b[4];
        if (b[5] > maxZ) maxZ = b[5];
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      coreLmvBounds = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
    }
  }

  onProgress?.(`Extrayendo propiedades de ${leafDbIds.length.toLocaleString("es-MX")} elementos…`);

  const propFilter = [
    "Category",
    "Categoría",
    "Mark",
    "Marca",
    "Type Name",
    "Nombre de tipo",
    "Level",
    "Nivel",
    "Base Constraint",
    "Restricción de base",
    "Height",
    "Altura",
    "Unconnected Height",
    "Phase Created",
    "Fase de creación",
  ];
  if (customSequenceParam && !propFilter.includes(customSequenceParam)) {
    propFilter.push(customSequenceParam);
  }

  const propMap = new Map<number, { name: string; props: Record<string, string> }>();
  const BATCH = 2000;
  for (let i = 0; i < leafDbIds.length; i += BATCH) {
    const slice = leafDbIds.slice(i, i + BATCH);
    const results = await getBulkPropsBatch(model, slice, propFilter);
    for (const r of results) {
      const props: Record<string, string> = {};
      for (const p of r.properties || []) {
        const key = String(p.displayName || p.attributeName || "").trim();
        const val = p.displayValue != null ? String(p.displayValue).trim() : "";
        if (key && val && !props[key]) props[key] = val;
      }
      propMap.set(r.dbId, { name: String(r.name || ""), props });
    }
  }

  onProgress?.("Calculando los 6 criterios de secuencia constructiva…");

  let minModelZ = Infinity;
  for (const b of boxMap.values()) {
    if (Number.isFinite(b.minZ) && b.minZ < minModelZ) minModelZ = b.minZ;
  }
  if (!Number.isFinite(minModelZ)) minModelZ = 0;

  let customParamCount = 0;
  let markCount = 0;

  const items: LiveSequenceItem[] = leafDbIds.map((dbId) => {
    const entry = propMap.get(dbId);
    const props = entry?.props || {};
    const rawCat = props["Category"] || props["Categoría"] || "Otros";
    const category = normalizeCategory(rawCat);
    const mark = (props["Mark"] || props["Marca"] || "").trim();
    const customSeq = customSequenceParam ? (props[customSequenceParam] || "").trim() : "";
    const typeName = (props["Type Name"] || props["Nombre de tipo"] || entry?.name?.replace(/\s*\[\d+\]\s*$/, "") || category).trim();
    const level = (props["Level"] || props["Nivel"] || props["Base Constraint"] || props["Restricción de base"] || "").trim();
    const box = boxMap.get(dbId);
    const minZ = box ? box.minZ : minModelZ;
    const height = box ? Math.max(0, box.maxZ - box.minZ) : 0;
    const { stage } = stageForCategory(category);

    if (customSeq) customParamCount++;
    if (mark) markCount++;

    return {
      dbId,
      name: entry?.name || `Elemento ${dbId}`,
      category,
      mark,
      customSeq,
      typeName,
      level,
      height,
      minZ,
      stage,
      rank: Infinity,
    };
  });

  const byDbId = new Map<number, LiveSequenceItem>();
  const categories = new Map<string, LiveSequenceItem[]>();
  for (const item of items) {
    byDbId.set(item.dbId, item);
    if (!categories.has(item.category)) categories.set(item.category, []);
    categories.get(item.category)!.push(item);
  }

  const plans = new Map<string, LiveSequencePlan>();

  // 1. AUTOMATIC: Constructive stage + elevation band (2m) + category/mark
  {
    const groupsMap = new Map<string, { stage: number; band: number; label: string; structLabel: string; items: LiveSequenceItem[] }>();
    for (const item of items) {
      const { stage, label: stageLabel } = stageForCategory(item.category);
      const band = Math.max(0, Math.floor((item.minZ - minModelZ) / 2.0));
      const key = `${String(stage).padStart(2, "0")}|${String(band).padStart(4, "0")}|${item.category}`;
      if (!groupsMap.has(key)) {
        const elevText = `${band * 2} m – ${(band + 1) * 2} m sobre la base del modelo`;
        groupsMap.set(key, {
          stage,
          band,
          label: `${item.category} · ${elevText}`,
          structLabel: stageLabel,
          items: [],
        });
      }
      groupsMap.get(key)!.items.push(item);
    }
    const sortedGroups = [...groupsMap.values()].sort((a, b) => {
      if (a.stage !== b.stage) return a.stage - b.stage;
      if (a.band !== b.band) return a.band - b.band;
      return naturalCompare(a.label, b.label);
    });
    plans.set(
      "automatic",
      buildStepsFromGroups(sortedGroups.map((g) => [g.label, g.structLabel, g.items]))
    );
  }

  // 2. MARK / 4D PARAMETER
  {
    const useCustom = customParamCount > 0;
    const groupsMap = new Map<string, LiveSequenceItem[]>();
    for (const item of items) {
      const key = useCustom ? item.customSeq || item.mark : item.mark;
      if (!key) continue;
      if (!groupsMap.has(key)) groupsMap.set(key, []);
      groupsMap.get(key)!.push(item);
    }
    if (groupsMap.size > 0) {
      const sorted = [...groupsMap.entries()].sort((a, b) => naturalCompare(a[0], b[0]));
      plans.set(
        "mark",
        buildStepsFromGroups(
          sorted.map(([k, list]) => [
            `${useCustom ? customSequenceParam : "Mark"}: ${k}`,
            `${list.length} elem.`,
            list,
          ])
        )
      );
    } else {
      // Fallback: if model has no Marks at all, group by Level + Category
      const fallbackMap = new Map<string, LiveSequenceItem[]>();
      for (const item of items) {
        const k = item.level ? `${item.level} · ${item.category}` : item.category;
        if (!fallbackMap.has(k)) fallbackMap.set(k, []);
        fallbackMap.get(k)!.push(item);
      }
      const sorted = [...fallbackMap.entries()].sort((a, b) => naturalCompare(a[0], b[0]));
      plans.set(
        "mark",
        buildStepsFromGroups(sorted.map(([k, list]) => [k, "Sin Mark (agrupado por nivel)", list]))
      );
    }
  }

  // 3. TYPE NAME
  {
    const groupsMap = new Map<string, LiveSequenceItem[]>();
    for (const item of items) {
      const k = item.typeName || item.category;
      if (!groupsMap.has(k)) groupsMap.set(k, []);
      groupsMap.get(k)!.push(item);
    }
    const sorted = [...groupsMap.entries()].sort((a, b) => naturalCompare(a[0], b[0]));
    plans.set(
      "typeName",
      buildStepsFromGroups(sorted.map(([k, list]) => [k, list[0]?.category || "", list]))
    );
  }

  // 4. HEIGHT (0.5 m bands, shortest to tallest)
  {
    const groupsMap = new Map<number, LiveSequenceItem[]>();
    for (const item of items) {
      const band = Math.round(item.height * 2) / 2;
      if (!groupsMap.has(band)) groupsMap.set(band, []);
      groupsMap.get(band)!.push(item);
    }
    const sorted = [...groupsMap.entries()].sort((a, b) => a[0] - b[0]);
    plans.set(
      "height",
      buildStepsFromGroups(
        sorted.map(([h, list]) => [
          `Altura ~${h.toFixed(1)} m`,
          `${list.length} elem.`,
          list,
        ])
      )
    );
  }

  // 5. BASE ELEVATION (1 m bands above model base)
  {
    const groupsMap = new Map<number, LiveSequenceItem[]>();
    for (const item of items) {
      const band = Math.max(0, Math.floor(item.minZ - minModelZ));
      if (!groupsMap.has(band)) groupsMap.set(band, []);
      groupsMap.get(band)!.push(item);
    }
    const sorted = [...groupsMap.entries()].sort((a, b) => a[0] - b[0]);
    plans.set(
      "elevation",
      buildStepsFromGroups(
        sorted.map(([b, list]) => [
          `${b} m – ${b + 1} m sobre la base del modelo`,
          `${list.length} elem.`,
          list,
        ])
      )
    );
  }

  // 6. CATEGORY (constructive stage order, then alphabetical)
  {
    const sortedCats = [...categories.entries()].sort((a, b) => {
      const sa = stageForCategory(a[0]).stage;
      const sb = stageForCategory(b[0]).stage;
      if (sa !== sb) return sa - sb;
      return naturalCompare(a[0], b[0]);
    });
    plans.set(
      "category",
      buildStepsFromGroups(
        sortedCats.map(([cat, list]) => [cat, stageForCategory(cat).label, list])
      )
    );
  }

  const world: LiveSequenceWorld = {
    items,
    byDbId,
    categories,
    plans,
    steps: [],
    mode: "automatic",
    included: 0,
    allDbIds: leafDbIds,
    customParamName: customSequenceParam,
    customParamCount,
    markCount,
    baseElevation: minModelZ,
    coreLmvBounds,
  };

  selectLiveSequence(world, "automatic");
  return world;
}

export function selectLiveSequence(world: LiveSequenceWorld, mode: string) {
  const plan = world.plans.get(mode) || world.plans.get("automatic");
  if (!plan) return;
  for (const item of world.items) item.rank = Infinity;
  plan.steps.forEach((step, idx) => {
    const rank = idx + 1;
    for (const dbId of step.dbIds) {
      const item = world.byDbId.get(dbId);
      if (item) item.rank = rank;
    }
  });
  world.steps = plan.steps;
  world.mode = mode;
  world.included = plan.included;
}

// ---------------------------------------------------------------------------
// Live APS FragmentList -> Three.js Geometry & Material Extractor
// ---------------------------------------------------------------------------

export interface ExtractedThreeModel {
  rootGroup: THREE.Group;
  dbIdToMeshes: Map<number, THREE.Mesh[]>;
  meshBaseY: Map<THREE.Mesh, number>;
  stats: { meshes: number; triangles: number };
  radius: number;
  center: THREE.Vector3;
  dispose: () => void;
}

function extractPositionsAndNormals(geom: any): THREE.BufferGeometry | null {
  if (!geom) return null;
  const posAttr = geom.attributes?.position;
  if (!posAttr) return null;

  let positions: Float32Array | null = null;
  let normals: Float32Array | null = null;

  // Case A: Interleaved LMV BufferGeometry (SVF1 Float32 & SVF2 quantized Uint16/Int16 + unpackXform)
  if (geom.vb && geom.vbstride && posAttr.isInterleaved !== false) {
    const vb = geom.vb as ArrayBufferView;
    const elemBytes = (vb as any).BYTES_PER_ELEMENT || 1;
    const strideBytes = geom.vbstride * elemBytes;
    if (strideBytes <= 0) return null;
    const vCount = Math.floor(vb.byteLength / strideBytes);
    if (vCount <= 0) return null;

    const dv = new DataView(vb.buffer, vb.byteOffset, vb.byteLength);
    const bytesPerItem: number = posAttr.bytesPerItem || 4;
    // In LMV, itemOffset is in units of vb's element size (4-byte floats for Float32Array, 1-byte for Uint8Array)
    const pOffBytes = (posAttr.itemOffset || 0) * elemBytes;
    const isSignedShort = posAttr.itemType === 5122 || posAttr.type === 5122; // gl.SHORT
    const isNormalized = Boolean(posAttr.normalize);

    positions = new Float32Array(vCount * 3);
    if (bytesPerItem === 2) {
      const denom = isNormalized ? (isSignedShort ? 32767 : 65535) : 1;
      for (let i = 0; i < vCount; i++) {
        const base = i * strideBytes + pOffBytes;
        if (base + 6 > vb.byteLength) break;
        if (isSignedShort) {
          positions[i * 3] = dv.getInt16(base, true) / denom;
          positions[i * 3 + 1] = dv.getInt16(base + 2, true) / denom;
          positions[i * 3 + 2] = dv.getInt16(base + 4, true) / denom;
        } else {
          positions[i * 3] = dv.getUint16(base, true) / denom;
          positions[i * 3 + 1] = dv.getUint16(base + 2, true) / denom;
          positions[i * 3 + 2] = dv.getUint16(base + 4, true) / denom;
        }
      }
    } else {
      for (let i = 0; i < vCount; i++) {
        const base = i * strideBytes + pOffBytes;
        if (base + 12 > vb.byteLength) break;
        positions[i * 3] = dv.getFloat32(base, true);
        positions[i * 3 + 1] = dv.getFloat32(base + 4, true);
        positions[i * 3 + 2] = dv.getFloat32(base + 8, true);
      }
    }

    // SVF2 quantized meshes store an affine unpackXform (Matrix4) mapping normalized [0..1] coords to local space
    if (geom.unpackXform && geom.unpackXform.elements && geom.unpackXform.elements.length === 16) {
      const m = geom.unpackXform.elements as number[];
      for (let i = 0; i < vCount; i++) {
        const x = positions[i * 3];
        const y = positions[i * 3 + 1];
        const z = positions[i * 3 + 2];
        positions[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        positions[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        positions[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
    }

    const normAttr = geom.attributes?.normal;
    if (normAttr && normAttr.itemSize === 3 && (!normAttr.bytesPerItem || normAttr.bytesPerItem === 4)) {
      const nOffBytes = (normAttr.itemOffset || 0) * elemBytes;
      normals = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        const base = i * strideBytes + nOffBytes;
        if (base + 12 > vb.byteLength) break;
        normals[i * 3] = dv.getFloat32(base, true);
        normals[i * 3 + 1] = dv.getFloat32(base + 4, true);
        normals[i * 3 + 2] = dv.getFloat32(base + 8, true);
      }
    }
  } else if (posAttr.array) {
    // Case B: Non-interleaved BufferAttribute
    positions = new Float32Array(posAttr.array);
    if (geom.unpackXform && geom.unpackXform.elements && geom.unpackXform.elements.length === 16) {
      const m = geom.unpackXform.elements as number[];
      const vCount = Math.floor(positions.length / 3);
      for (let i = 0; i < vCount; i++) {
        const x = positions[i * 3];
        const y = positions[i * 3 + 1];
        const z = positions[i * 3 + 2];
        positions[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        positions[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        positions[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
    }
    const normAttr = geom.attributes?.normal;
    if (normAttr?.array && normAttr.array.length === positions.length) {
      normals = new Float32Array(normAttr.array);
    }
  }

  if (!positions || positions.length < 9) return null;

  // Reject geometries with NaN/Infinity positions
  if (!Number.isFinite(positions[0]) || !Number.isFinite(positions[1]) || !Number.isFinite(positions[2])) {
    return null;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(positions, 3));

  const rawIb = geom.ib || geom.index?.array;
  if (rawIb && rawIb.length >= 3) {
    const idx =
      rawIb instanceof Uint32Array
        ? new Uint32Array(rawIb)
        : new Uint16Array(rawIb);
    out.setIndex(new THREE.BufferAttribute(idx, 1));
  }

  if (normals) {
    out.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  } else {
    out.computeVertexNormals();
  }

  return out;
}

function lmvColorToHex(lmvMat: any): { hex: number; opacity: number; roughness: number; metalness: number } {
  let r = 0.78;
  let g = 0.79;
  let b = 0.81;
  let opacity = 1;
  let roughness = 0.72;
  let metalness = 0.08;

  try {
    // Support standard MeshPhongMaterial, MeshPhysicalMaterial, and SVF2 Prism shaders
    const col =
      lmvMat?.color ||
      lmvMat?.uniforms?.diffuse?.value ||
      lmvMat?.uniforms?.baseColor?.value ||
      lmvMat?.diffuse;
    if (col && typeof col.r === "number") {
      r = Math.min(1, Math.max(0, col.r));
      g = Math.min(1, Math.max(0, col.g));
      b = Math.min(1, Math.max(0, col.b));
    }
    const op =
      typeof lmvMat?.opacity === "number"
        ? lmvMat.opacity
        : typeof lmvMat?.uniforms?.opacity?.value === "number"
          ? lmvMat.uniforms.opacity.value
          : 1;
    opacity = Math.min(1, Math.max(0.12, op));
    if (lmvMat?.transparent && opacity >= 0.99) {
      opacity = 0.45;
    }
    if (typeof lmvMat?.roughness === "number") roughness = lmvMat.roughness;
    if (typeof lmvMat?.metalness === "number") metalness = lmvMat.metalness;
  } catch {
    // defaults
  }

  const color = new THREE.Color(r, g, b);
  return { hex: color.getHex(), opacity, roughness, metalness };
}

/**
 * Extracts all renderable fragments from a loaded APS Viewer model into a Three.js Group,
 * indexed by Revit dbId for real-time 4D sequence playback & category filtering.
 */
export async function extractThreeModelFromAps(
  model: any,
  onProgress?: (msg: string) => void
): Promise<ExtractedThreeModel> {
  const fragList = model.getFragmentList();
  const fragCount: number = fragList ? fragList.getCount() : 0;
  const unitScale = getModelUnitScaleToMeters(model);

  const rootGroup = new THREE.Group();
  const modelHolder = new THREE.Group();
  // Revit is Z-up, Three.js is Y-up -> rotate -90 deg around X and scale to meters
  modelHolder.rotation.x = -Math.PI / 2;
  modelHolder.scale.setScalar(unitScale);
  rootGroup.add(modelHolder);

  const dbIdToMeshes = new Map<number, THREE.Mesh[]>();
  const meshBaseY = new Map<THREE.Mesh, number>();
  const geomCache = new Map<any, THREE.BufferGeometry | null>();
  const matCache = new Map<string, THREE.MeshStandardMaterial>();
  const createdGeoms: THREE.BufferGeometry[] = [];
  const createdMats: THREE.MeshStandardMaterial[] = [];

  const getMat = (lmvMat: any): THREE.MeshStandardMaterial => {
    const info = lmvColorToHex(lmvMat);
    const key = `${info.hex}_${Math.round(info.opacity * 20)}_${Math.round(info.roughness * 10)}_${Math.round(info.metalness * 10)}`;
    let m = matCache.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        color: info.hex,
        opacity: info.opacity,
        transparent: info.opacity < 0.98,
        roughness: info.roughness,
        metalness: info.metalness,
        side: THREE.DoubleSide,
      });
      matCache.set(key, m);
      createdMats.push(m);
    }
    return m;
  };

  let meshCount = 0;
  let triangleCount = 0;
  const LmvMatrix4 = window.Autodesk?.Viewing?.Private?.THREE?.Matrix4;
  const tmpLmvMtx = LmvMatrix4 ? new LmvMatrix4() : new THREE.Matrix4();
  const threeMtx = new THREE.Matrix4();

  const CHUNK = 600;
  for (let start = 0; start < fragCount; start += CHUNK) {
    const end = Math.min(fragCount, start + CHUNK);
    if (onProgress && start % (CHUNK * 3) === 0) {
      onProgress(`Preparando escena Three.js (${Math.round((100 * start) / Math.max(1, fragCount))}%)…`);
      await new Promise((r) => setTimeout(r, 0));
    }
    for (let f = start; f < end; f++) {
      const dbId = fragList.getObjectId(f);
      if (dbId <= 0) continue;
      const lmvGeom = fragList.getGeometry(f);
      if (!lmvGeom) continue;

      // Skip line/point fragments
      if (lmvGeom.isLines || lmvGeom.isWideLines || lmvGeom.isPoints) continue;

      let threeGeom = geomCache.get(lmvGeom);
      if (threeGeom === undefined) {
        threeGeom = extractPositionsAndNormals(lmvGeom);
        geomCache.set(lmvGeom, threeGeom);
        if (threeGeom) createdGeoms.push(threeGeom);
      }
      if (!threeGeom) continue;

      const lmvMat = fragList.getMaterial(f);
      const mat = getMat(lmvMat);

      fragList.getWorldMatrix(f, tmpLmvMtx);
      threeMtx.fromArray(tmpLmvMtx.elements);

      const mesh = new THREE.Mesh(threeGeom, mat);
      mesh.matrixAutoUpdate = true;
      mesh.applyMatrix4(threeMtx);
      mesh.castShadow = !mat.transparent;
      mesh.receiveShadow = true;
      mesh.userData.dbId = dbId;

      modelHolder.add(mesh);
      meshBaseY.set(mesh, mesh.position.y);

      if (!dbIdToMeshes.has(dbId)) dbIdToMeshes.set(dbId, []);
      dbIdToMeshes.get(dbId)!.push(mesh);

      meshCount++;
      const idx = threeGeom.getIndex();
      triangleCount += idx ? idx.count / 3 : threeGeom.getAttribute("position").count / 3;
    }
  }

  // Center X/Z at origin and sit minY on ground plane (y = 0) using trimmed core bounds so outliers don't push the camera to infinity
  rootGroup.updateMatrixWorld(true);
  const meshBoxes: THREE.Box3[] = [];
  modelHolder.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const b = new THREE.Box3().setFromObject(obj);
      if (!b.isEmpty()) meshBoxes.push(b);
    }
  });

  const coreBox = new THREE.Box3();
  if (meshBoxes.length > 0) {
    const cxs = meshBoxes.map((b) => (b.min.x + b.max.x) * 0.5).sort((a, b) => a - b);
    const cys = meshBoxes.map((b) => (b.min.y + b.max.y) * 0.5).sort((a, b) => a - b);
    const czs = meshBoxes.map((b) => (b.min.z + b.max.z) * 0.5).sort((a, b) => a - b);
    const lo = Math.floor(meshBoxes.length * 0.02);
    const hi = Math.min(meshBoxes.length - 1, Math.floor(meshBoxes.length * 0.98));
    const px = Math.max(5, (cxs[hi] - cxs[lo]) * 0.2);
    const py = Math.max(5, (cys[hi] - cys[lo]) * 0.2);
    const pz = Math.max(5, (czs[hi] - czs[lo]) * 0.2);
    for (const b of meshBoxes) {
      const cx = (b.min.x + b.max.x) * 0.5;
      const cy = (b.min.y + b.max.y) * 0.5;
      const cz = (b.min.z + b.max.z) * 0.5;
      if (
        cx >= cxs[lo] - px && cx <= cxs[hi] + px &&
        cy >= cys[lo] - py && cy <= cys[hi] + py &&
        cz >= czs[lo] - pz && cz <= czs[hi] + pz
      ) {
        coreBox.union(b);
      }
    }
  }
  if (coreBox.isEmpty()) {
    coreBox.setFromObject(rootGroup);
  }

  const center = new THREE.Vector3();
  if (!coreBox.isEmpty()) {
    coreBox.getCenter(center);
    modelHolder.position.set(-center.x, -coreBox.min.y, -center.z);
    rootGroup.updateMatrixWorld(true);
    coreBox.translate(new THREE.Vector3(-center.x, -coreBox.min.y, -center.z));
  }

  const finalCenter = new THREE.Vector3();
  const sphere = new THREE.Sphere();
  if (!coreBox.isEmpty()) {
    coreBox.getCenter(finalCenter);
    coreBox.getBoundingSphere(sphere);
  }
  const radius = Math.max(5, Math.min(5000, sphere.radius || 25));

  console.info(
    `[FormaSequence Three.js] Extracted ${meshCount} meshes (${Math.round(triangleCount).toLocaleString()} tris) from ${fragCount} fragments; coreRadius=${radius.toFixed(1)}m`
  );

  const dispose = () => {
    for (const g of createdGeoms) g.dispose();
    for (const m of createdMats) m.dispose();
    dbIdToMeshes.clear();
    meshBaseY.clear();
  };

  return {
    rootGroup,
    dbIdToMeshes,
    meshBaseY,
    stats: { meshes: meshCount, triangles: Math.round(triangleCount) },
    radius,
    center: finalCenter,
    dispose,
  };
}
