import { datasetFileUrl, listDatasetFiles, type DatasetFile } from "../api";
import { fetchDatasetFile } from "../splatCache";

/*
 * Baked construction sequence ("lecg-sequence-scene/1") stored in ACC Visualization/<dataset>:
 *   sequence.json.gz        manifest: materials, draw batches, ray textures, presets, camera (array data as descriptors)
 *   geometry-N.bin.gz       draw-batch arrays (positions, normals, slots, indices, instance matrices/colours)
 *   ray-N.bin.gz            BVH float textures for the traced sun
 *   world-N.bin.gz          per-element category, sweep axes and the element order of every preset
 *   *.hdr / *.jpg           CC0 sky and surface textures
 * Baked once from the DevCon sequence viewer (APS Viewer + Three.js), so the Hub needs no APS call at runtime.
 * Every file is kept in the browser cache by ACC version; gzip is inflated in the browser (DecompressionStream).
 */

type Group = "geometry" | "ray" | "world";
type Descriptor = { g: Group; f: number; o: number; n: number; t: "f32" | "f64" | "u32" | "i32" | "u16" | "i16" | "u8" | "i8" };
type BatchAttr = { a: Descriptor; size: number; normalized: boolean; instanced: boolean };

export type SequenceManifest = {
  format: "lecg-sequence-scene/1";
  title: string;
  subtitle: string;
  bakedAt: string;
  sources: { id: string; label: string; name?: string; version?: number; view?: string; elements: number; marked: number; fragments: number }[];
  items: number;
  counts: { fragments: number; triangles: number; movingTriangles: number; rayFragments: number };
  core: number[];
  bounds: number[];
  rayRoot: number;
  camera: { eye: number[]; target: number[]; up: number[]; fov: number } | null;
  looks: { mode: "mesh" | "line" | "point"; type: string; map: null }[];
  batches: {
    kind: "instances" | "mesh" | "line" | "points";
    material: number;
    sphere: number[] | null;
    attrs: Record<string, BatchAttr>;
    slots: Descriptor;
    index: Descriptor;
    coarse: Descriptor | null;
    matrices: Descriptor | null;
    colors: Descriptor | null;
  }[];
  rayTextures: { width: number; height: number; data: Descriptor }[];
  world: {
    categories: string[];
    itemCategory: Descriptor;
    axes: Descriptor;
    base: number;
    presets: Record<string, { included: number; measuredHeights?: number; steps: [string, string, number, number][]; ids: Descriptor }>;
  };
  files: Record<Group, { name: string; size: number; gzName: string; gzSize: number }[]>;
  assets: { skyLight: string; skyBackdrop: string; surfaces: Record<string, [string, string]> };
  credits?: string;
};

export type TypedArray = Float32Array | Float64Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Int8Array;

export type SequenceBatch = {
  kind: "instances" | "mesh" | "line" | "points";
  material: number;
  sphere: number[] | null;
  attrs: Record<string, [TypedArray, number, boolean, boolean]>;
  slots: Uint32Array;
  index: TypedArray;
  coarse: TypedArray | null;
  matrices: Float32Array | null;
  colors: Float32Array | null;
};

export type SequenceItem = { slot: number; rank: number; category: string };
export type SequenceStep = { label: string; structuralLabel: string; ids: Uint32Array; visible: number; structuralCount: number };

export type SequenceWorld = {
  items: SequenceItem[];
  categories: Map<string, SequenceItem[]>;
  plans: Map<string, { steps: SequenceStep[]; included: number; measuredHeights?: number }>;
  steps: SequenceStep[];
  mode: string;
  included: number;
  measuredHeights?: number;
};

export type SequenceAssets = {
  skyLight: ArrayBuffer;
  skyBackdrop: Blob;
  surfaces: Record<string, [Blob, Blob]>;
};

export type LoadedSequence = {
  manifest: SequenceManifest;
  batches: SequenceBatch[];
  rayTextures: { width: number; height: number; data: Float32Array }[];
  axes: Float32Array;
  world: SequenceWorld;
  assets: SequenceAssets;
  fromCache: boolean;
};

export type LoadProgress = { got: number; total: number; fromCache: boolean; stage: string };

const CTORS = {
  f32: Float32Array,
  f64: Float64Array,
  u32: Uint32Array,
  i32: Int32Array,
  u16: Uint16Array,
  i16: Int16Array,
  u8: Uint8Array,
  i8: Int8Array,
} as const;

export const SEQUENCE_PRESETS: { value: string; label: string; title: string }[] = [
  { value: "automatic", label: "Automática", title: "Federación completa con Marks de instancia y orden constructivo inferido." },
  { value: "mark", label: "Mark (instancia)", title: "Agrupa por el Mark de instancia publicado en Revit, en orden natural." },
  { value: "typeName", label: "Nombre de tipo", title: "Agrupa por el Type Name publicado en Revit, en orden natural." },
  { value: "height", label: "Altura del elemento", title: "Altura del elemento en metros, del más bajo al más alto (Height publicado o extensión vertical)." },
  { value: "elevation", label: "Elevación de base", title: "Elevación inferior en franjas de 1 m sobre el punto más bajo de la federación." },
  { value: "category", label: "Categoría", title: "Un paso por categoría de Revit, en orden de etapa constructiva y luego por nombre." },
];

async function inflate(response: Response, onBytes: (n: number) => void, gzip: boolean): Promise<ArrayBuffer> {
  if (!response.body) throw new Error("Respuesta vacía");
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      onBytes(chunk.byteLength);
      controller.enqueue(chunk);
    },
  });
  let stream: ReadableStream<Uint8Array> = response.body.pipeThrough(counter);
  if (gzip) stream = stream.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Response(stream).arrayBuffer();
}

async function pool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      out[i] = await jobs[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  return out;
}

/** Download (or read the local copy of) every file of the dataset and decode it into typed arrays. */
export async function loadSequence(dataset: string, onProgress: (p: LoadProgress) => void, signal?: AbortSignal): Promise<LoadedSequence> {
  if (typeof DecompressionStream === "undefined") throw new Error("Este navegador no puede descomprimir el modelo (DecompressionStream). Actualiza el navegador.");
  const listing = await listDatasetFiles(dataset);
  const files = new Map<string, DatasetFile>(listing.map((f) => [f.name, f]));
  const need = (name: string) => {
    const f = files.get(name);
    if (!f) throw Object.assign(new Error(`Falta ${name} en ACC (Visualization/${dataset}).`), { status: 404 });
    return f;
  };

  let got = 0;
  let total = need("sequence.json.gz").size || 0;
  let allCached = true;
  const report = (stage: string) => onProgress({ got, total, fromCache: allCached, stage });
  const read = async (name: string, gzip: boolean) => {
    const f = need(name);
    const { response, fromCache } = await fetchDatasetFile(datasetFileUrl(dataset, name), dataset, name, f.versionId, signal);
    if (!fromCache) allCached = false;
    return inflate(response, (n) => {
      got += n;
      report("download");
    }, gzip);
  };

  report("manifest");
  const manifest = JSON.parse(new TextDecoder().decode(await read("sequence.json.gz", true))) as SequenceManifest;
  if (manifest.format !== "lecg-sequence-scene/1") throw new Error(`Formato no soportado: ${manifest.format}`);

  const binNames = (Object.keys(manifest.files) as Group[]).flatMap((g) => manifest.files[g].map((f, i) => ({ g, i, name: f.gzName })));
  const assetNames = [manifest.assets.skyLight, manifest.assets.skyBackdrop, ...Object.values(manifest.assets.surfaces).flat()];
  total += [...binNames.map((b) => b.name), ...assetNames].reduce((a, n) => a + (need(n).size || 0), 0);
  report("download");

  const buffers: Record<Group, ArrayBuffer[]> = { geometry: [], ray: [], world: [] };
  const assetBuffers = new Map<string, ArrayBuffer>();
  await pool(
    [
      ...binNames.map((b) => async () => {
        buffers[b.g][b.i] = await read(b.name, true);
      }),
      ...assetNames.map((name) => async () => {
        assetBuffers.set(name, await read(name, false));
      }),
    ],
    3
  );
  report("decode");

  const view = <A extends TypedArray>(d: Descriptor): A => {
    const Ctor = CTORS[d.t];
    return new Ctor(buffers[d.g][d.f], d.o, d.n) as A;
  };
  const opt = <A extends TypedArray>(d: Descriptor | null) => (d ? view<A>(d) : null);

  const batches: SequenceBatch[] = manifest.batches.map((b) => ({
    kind: b.kind,
    material: b.material,
    sphere: b.sphere,
    attrs: Object.fromEntries(Object.entries(b.attrs).map(([name, a]) => [name, [view(a.a), a.size, a.normalized, a.instanced]])),
    slots: view<Uint32Array>(b.slots),
    index: view(b.index),
    coarse: opt(b.coarse),
    matrices: opt<Float32Array>(b.matrices),
    colors: opt<Float32Array>(b.colors),
  }));
  const rayTextures = manifest.rayTextures.map((r) => ({ width: r.width, height: r.height, data: view<Float32Array>(r.data) }));
  const axes = view<Float32Array>(manifest.world.axes);

  // World: one item per element slot, its category, and the step order of every preset.
  const itemCategory = view<Uint16Array>(manifest.world.itemCategory);
  const items: SequenceItem[] = Array.from({ length: manifest.items }, (_, slot) => ({
    slot,
    rank: Infinity,
    category: manifest.world.categories[itemCategory[slot]] ?? "Otros",
  }));
  const categories = new Map<string, SequenceItem[]>();
  for (const item of items) {
    if (!categories.has(item.category)) categories.set(item.category, []);
    categories.get(item.category)!.push(item);
  }
  const plans = new Map<string, { steps: SequenceStep[]; included: number; measuredHeights?: number }>();
  for (const [mode, p] of Object.entries(manifest.world.presets)) {
    const ids = view<Uint32Array>(p.ids);
    let offset = 0;
    const steps = p.steps.map(([label, structuralLabel, count, structuralCount]) => {
      const step = { label, structuralLabel, ids: ids.subarray(offset, offset + count), visible: 0, structuralCount };
      offset += count;
      return step;
    });
    plans.set(mode, { steps, included: p.included, measuredHeights: p.measuredHeights });
  }
  const world: SequenceWorld = { items, categories, plans, steps: [], mode: "", included: 0 };
  selectSequence(world, "automatic");

  const blob = (name: string, type: string) => new Blob([assetBuffers.get(name)!], { type });
  const assets: SequenceAssets = {
    skyLight: assetBuffers.get(manifest.assets.skyLight)!,
    skyBackdrop: blob(manifest.assets.skyBackdrop, "image/jpeg"),
    surfaces: Object.fromEntries(
      Object.entries(manifest.assets.surfaces).map(([type, [color, normal]]) => [type, [blob(color, "image/jpeg"), blob(normal, "image/jpeg")]])
    ),
  };
  return { manifest, batches, rayTextures, axes, world, assets, fromCache: allCached };
}

/** Same ranking as federation.js selectSequence: an element's rank is its step number, Infinity when not in the preset. */
export function selectSequence(world: SequenceWorld, mode: string) {
  const plan = world.plans.get(mode);
  if (!plan) throw new Error(`Secuencia desconocida: ${mode}`);
  for (const item of world.items) item.rank = Infinity;
  let visible = 0;
  plan.steps.forEach((step, i) => {
    for (const slot of step.ids) world.items[slot].rank = i + 1;
    visible += step.ids.length;
    step.visible = visible;
  });
  world.steps = plan.steps;
  world.mode = mode;
  world.included = visible;
  world.measuredHeights = plan.measuredHeights;
}
