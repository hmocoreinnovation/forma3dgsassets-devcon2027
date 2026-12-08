import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { FINISHES, REVEAL_SECONDS, program, projectSurface, standardMaterial, type Surface } from "./sequenceShaders";
import type { LoadedSequence, SequenceBatch, SequenceItem } from "./sequenceData";

/*
 * Realistic construction-sequence studio: the restore path of the DevCon viewer's createStudio (studio.js), fed from the
 * baked ACC files instead of the APS viewer. Daylight from the Autumn Field HDR, PCF sun shadows while moving and a
 * ray-traced sun + one-bounce sky light when the camera rests; elements reveal with a sweep when the sequence advances.
 */

export type StudioApi = {
  dispose(): void;
  rendererLabel: string;
  gpuLabel: string;
  readonly lightingStatus: string;
  readonly fps: number;
  setNavigation(mode: "orbit" | "pan"): void;
  resetView(): void;
  suspend(): void;
  resume(): void;
  resetSequence(next: number, enabled: (item: SequenceItem) => boolean): void;
  beginPlayback(): void;
  settle(): void;
  move(previous: number, next: number, animated: boolean): void;
  setVisible(items: SequenceItem[], enabled: (item: SequenceItem) => boolean): void;
};

type DrawBatch = { obj: T.Mesh | T.InstancedMesh | T.LineSegments | T.Points; slots: Uint32Array; ranks: Float64Array | number[] };

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const SURFACE_LOOK: Record<string, [number, number[], number]> = {
  earth: [4, [83, 73, 59], 0.78],
  asphalt: [2.6, [134, 129, 126], 0.72],
  vegetation: [5, [114, 97, 36], 0.85],
  concrete: [3, [120, 110, 91], 0.48],
};

function unpackBatch(data: SequenceBatch, material: T.Material): DrawBatch {
  const g = new T.BufferGeometry();
  for (const [name, [array, size, normal, instanced]] of Object.entries(data.attrs)) {
    const Attribute = instanced ? T.InstancedBufferAttribute : T.BufferAttribute;
    g.setAttribute(name, new Attribute(array, size, normal));
  }
  g.setIndex(new T.BufferAttribute(data.index, 1));
  let obj: DrawBatch["obj"];
  if (data.kind === "instances") {
    const mesh = new T.InstancedMesh(g, material, 0);
    mesh.instanceMatrix = new T.InstancedBufferAttribute(data.matrices!, 16);
    mesh.instanceColor = new T.InstancedBufferAttribute(data.colors!, 3);
    mesh.count = data.slots.length;
    if (data.sphere) mesh.boundingSphere = new T.Sphere(new T.Vector3().fromArray(data.sphere), data.sphere[3]);
    obj = mesh;
  } else {
    obj = data.kind === "mesh" ? new T.Mesh(g, material) : data.kind === "line" ? new T.LineSegments(g, material) : new T.Points(g, material);
  }
  return { obj, slots: data.slots, ranks: (obj as T.InstancedMesh).isInstancedMesh ? new Float64Array(data.slots.length) : [0] };
}

export async function createSequenceStudio(host: HTMLElement, data: LoadedSequence, report: (message: string) => void): Promise<StudioApi> {
  const { manifest, world } = data;
  const renderer = new T.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  let shaderFault = false;
  renderer.debug.onShaderError = (gl, _program, vs, fs) => {
    shaderFault = true;
    console.error("[Secuencia] daylight shader failed", gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs));
  };
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
  host.append(renderer.domElement);

  const scene = new T.Scene();
  const building = new T.Group();
  scene.add(building);
  const camera = new T.PerspectiveCamera(47, 1, 0.1, 10000);
  const controls = new OrbitControls(camera, renderer.domElement);
  const clock = () => performance.now() / 1000;

  const width = Math.min(1024, Math.max(1, world.items.length));
  const height = Math.ceil(world.items.length / width) || 1;
  const seq = new Float32Array(width * height * 4);
  const axes = new Float32Array(seq.length);
  for (const item of world.items) seq[item.slot * 4] = item.rank;
  const tex = new T.DataTexture(seq, width, height, T.RGBAFormat, T.FloatType);
  tex.needsUpdate = true;
  const sweep = new T.DataTexture(axes, width, height, T.RGBAFormat, T.FloatType);
  const u: Record<string, T.IUniform> = {
    sequenceData: { value: tex },
    sweepData: { value: sweep },
    textureWidth: { value: width },
    lastStep: { value: world.steps.length },
    clock: { value: 0 },
    settledAt: { value: 0 },
    rayNodes: { value: null },
    rayTriangles: { value: null },
    rayInstances: { value: null },
    rayRoot: { value: 0 },
    rayBias: { value: 0.018 },
    rayActive: { value: false },
    rayMix: { value: 0 },
    raySunDirection: { value: new T.Vector3() },
  };
  const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, side: T.DoubleSide });
  program(depth, u);

  const materials: T.Material[] = [];
  const textures: T.Texture[] = [];
  const geometries = new Set<T.BufferGeometry>();
  const lods: { geometry: T.BufferGeometry; full: T.BufferAttribute; coarse: T.BufferAttribute }[] = [];
  const rayMaterials = new Map<T.Material, T.Material>();
  const drawBatches: DrawBatch[] = [];
  const leavingBatches: { rank: number; end: number }[] = [];
  let frame: number | null = null;
  let refine: ReturnType<typeof setTimeout> | undefined;
  let until = 0;
  let observer: ResizeObserver | undefined;
  let environment: T.WebGLRenderTarget | undefined;
  let floorMaterial: T.MeshStandardMaterial | undefined;
  let rayTextures: T.DataTexture[] = [];
  let disposed = false;
  let playing = false;
  let active = false;
  let rayReady = false;
  let radius = 1;
  let fast = false;
  let lastMove = 0;
  let gesture = false;
  let rayStart = 0;
  let rayFrom = 0;
  let rayTarget = 0;
  let lightingStatus = "Refinando la iluminación trazada…";
  let fps = 0;
  let frames = 0;
  let busyMs = 0;
  let lastFrame = 0;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  let fence: WebGLSync | null = null;
  let startRayCompile: (() => void) | null = null;
  let resumeRayCompile: (() => void) | null = null;
  const fullRatio = renderer.getPixelRatio();

  function cullBatches(rank: number) {
    for (const { obj, ranks } of drawBatches) {
      obj.visible = ranks[0] <= rank;
      if ((obj as T.InstancedMesh).isInstancedMesh) {
        let low = 0;
        let high = ranks.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (ranks[mid] <= rank) low = mid + 1;
          else high = mid;
        }
        (obj as T.InstancedMesh).count = low;
      }
    }
  }
  function detail(low: boolean) {
    if (fast === low) return;
    fast = low;
    const orbitRatio = Math.sqrt(850000 / Math.max(1, host.clientWidth * host.clientHeight));
    renderer.setPixelRatio(low ? Math.min(fullRatio, 0.85, orbitRatio) : fullRatio);
    for (const entry of lods) entry.geometry.setIndex(low ? entry.coarse : entry.full);
  }
  function render() {
    frame = null;
    if (disposed) return;
    if (fence) {
      if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
        schedule();
        return;
      }
      gl.deleteSync(fence);
      fence = null;
    }
    camera.near = Math.max(0.035, Math.min(25, camera.position.distanceTo(controls.target) * 0.024));
    camera.updateProjectionMatrix();
    u.clock.value = clock();
    if (until) {
      renderer.shadowMap.needsUpdate = true;
      if (u.clock.value >= until) until = 0;
    }
    if (leavingBatches.length) {
      while (leavingBatches.length && leavingBatches[0].end <= u.clock.value) leavingBatches.shift();
      cullBatches(leavingBatches.reduce((peak, b) => Math.max(peak, b.rank), u.lastStep.value));
    }
    if (rayStart) {
      const duration = rayTarget > 0 ? 0.3 : 0.12;
      const t = Math.min(1, (u.clock.value - rayStart) / duration);
      u.rayMix.value = T.MathUtils.lerp(rayFrom, rayTarget, t * t * (3 - 2 * t));
      if (t === 1) {
        rayStart = 0;
        u.rayActive.value = rayTarget > 0;
      }
    }
    renderer.render(scene, camera);
    // Frames are drawn on demand: measure the rate only across consecutive frames (camera or sequence in motion).
    const now = performance.now();
    if (now - lastFrame < 120) {
      busyMs += now - lastFrame;
      frames++;
      if (busyMs > 1000) {
        fps = Math.round((frames * 1000) / busyMs);
        frames = 0;
        busyMs = 0;
      }
    }
    lastFrame = now;
    // Only one expensive refinement may sit on the GPU queue at a time.
    if (!fast || u.rayActive.value) {
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
    }
    if (until || rayStart) schedule();
  }
  function schedule() {
    if (active && !disposed && frame === null) frame = requestAnimationFrame(render);
  }
  function fadeRays(target: number) {
    if (target === rayTarget) return;
    rayFrom = u.rayMix.value;
    rayTarget = target;
    rayStart = clock();
    u.rayActive.value = Boolean(rayTextures.length && (rayFrom || target));
    schedule();
  }
  function interact() {
    if (!active) return;
    detail(true);
    fadeRays(0);
    clearTimeout(refine);
    schedule();
    if (!playing && !gesture)
      refine = setTimeout(() => {
        detail(false);
        schedule();
        if (resumeRayCompile) {
          resumeRayCompile();
          resumeRayCompile = null;
        }
        if (startRayCompile) {
          startRayCompile();
          startRayCompile = null;
        }
        refine = setTimeout(() => {
          if (rayReady) fadeRays(1);
        }, 350);
      }, 650);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (frame !== null) cancelAnimationFrame(frame);
    clearTimeout(refine);
    observer?.disconnect();
    controls.dispose();
    if (fence) gl.deleteSync(fence);
    if (resumeRayCompile) resumeRayCompile();
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    rayMaterials.forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
    rayTextures.forEach((t) => t.dispose());
    scene.traverse((obj) => {
      if ((obj as T.InstancedMesh).isInstancedMesh) (obj as T.InstancedMesh).dispose();
      (obj as T.DirectionalLight).shadow?.dispose();
    });
    environment?.dispose();
    floorMaterial?.dispose();
    depth.dispose();
    tex.dispose();
    sweep.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }

  try {
    // ---- surfaces (CC0 tileable textures projected in world space)
    report("Preparando materiales…");
    const loader = new T.TextureLoader();
    const loadBlob = async (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      try {
        return await loader.loadAsync(url);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    const surfaces = new Map<string, Surface>();
    await Promise.all(
      Object.entries(data.assets.surfaces).map(async ([type, [colorBlob, normalBlob]]) => {
        const look = SURFACE_LOOK[type];
        if (!look) return;
        const [color, normal] = await Promise.all([loadBlob(colorBlob), loadBlob(normalBlob)]);
        for (const t of [color, normal]) {
          t.wrapS = t.wrapT = T.RepeatWrapping;
          t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
          textures.push(t);
        }
        color.colorSpace = T.SRGBColorSpace;
        const [repeat, mean, amount] = look;
        surfaces.set(type, {
          tileMap: { value: color },
          tileNormal: { value: normal },
          tileRepeat: { value: repeat },
          tileMean: { value: new T.Color().setRGB(mean[0] / 255, mean[1] / 255, mean[2] / 255, T.SRGBColorSpace) },
          tileStrength: { value: amount },
          organic: { value: type === "earth" || type === "vegetation" ? 1 : 0 },
        });
      })
    );
    if (surfaces.has("concrete")) surfaces.set("paving", { ...surfaces.get("concrete")!, paving: true });

    // ---- one material per baked palette entry (the per-element tint is baked into vertex / instance colours)
    const restored = manifest.looks.map((look) => {
      const material =
        look.mode === "mesh"
          ? standardMaterial(FINISHES[look.type] ? look.type : "general")
          : look.mode === "line"
          ? new T.LineBasicMaterial({ vertexColors: true })
          : new T.PointsMaterial({ vertexColors: true, size: 0.12 });
      const surface = look.mode === "mesh" ? surfaces.get(look.type) || null : null;
      program(material, u, look.mode === "mesh", look.type, surface);
      materials.push(material);
      if (look.mode === "mesh") {
        const traced = material.clone();
        program(traced, u, true, look.type, surface, true);
        rayMaterials.set(material, traced);
      }
      return material;
    });

    // ---- draw batches
    report("Abriendo la geometría preparada…");
    axes.set(data.axes.subarray(0, axes.length));
    sweep.needsUpdate = true;
    let yielded = performance.now();
    for (const batchData of data.batches) {
      const batch = unpackBatch(batchData, restored[batchData.material]);
      const g = batch.obj.geometry;
      if (batchData.coarse) lods.push({ geometry: g, full: g.index!, coarse: new T.BufferAttribute(batchData.coarse, 1) });
      drawBatches.push(batch);
      const obj = batch.obj;
      obj.receiveShadow = (obj as T.Mesh).isMesh;
      obj.castShadow = Boolean((obj as T.Mesh).isMesh && !(obj.material as T.Material).transparent);
      obj.customDepthMaterial = depth;
      geometries.add(g);
      building.add(obj);
      if (performance.now() - yielded > 12) {
        await nextTask();
        yielded = performance.now();
      }
    }
    rayTextures = data.rayTextures.map((image) => {
      const t = new T.DataTexture(image.data, image.width, image.height, T.RGBAFormat, T.FloatType);
      t.needsUpdate = true;
      return t;
    });
    [u.rayNodes.value, u.rayTriangles.value, u.rayInstances.value] = rayTextures;
    u.rayRoot.value = manifest.rayRoot;

    const core = new T.Box3(new T.Vector3().fromArray(manifest.core, 0), new T.Vector3().fromArray(manifest.core, 3));
    const bounds = new T.Box3(new T.Vector3().fromArray(manifest.bounds, 0), new T.Vector3().fromArray(manifest.bounds, 3));
    if (core.isEmpty()) core.copy(bounds);
    const size = core.getSize(new T.Vector3());
    const target = core.getCenter(new T.Vector3());
    radius = size.length() / 2;
    const overall = bounds.getSize(new T.Vector3()).length() / 2;
    u.rayBias.value = Math.max(0.001, Math.min(0.018, radius * 0.000035));

    // ---- photographic sky, image-based light and the sun measured from the panorama
    report("Preparando el cielo fotográfico…");
    await nextTask();
    const hdr = new HDRLoader().parse(data.assets.skyLight);
    const backdrop = await loadBlob(data.assets.skyBackdrop);
    backdrop.mapping = T.EquirectangularReflectionMapping;
    backdrop.colorSpace = T.SRGBColorSpace;
    textures.push(backdrop);
    scene.background = backdrop;
    scene.backgroundRotation.y = -1.03;
    // The directional light models the solar disc: cap it in the probe so it does not light shadow sides twice.
    const indirect = new T.DataTexture(hdr.data.slice() as Uint16Array, hdr.width, hdr.height, T.RGBAFormat, hdr.type);
    indirect.mapping = T.EquirectangularReflectionMapping;
    indirect.colorSpace = T.LinearSRGBColorSpace;
    indirect.minFilter = T.LinearFilter;
    indirect.magFilter = T.LinearFilter;
    indirect.flipY = true;
    const cap = T.DataUtils.toHalfFloat(8);
    const px = indirect.image.data as Uint16Array;
    for (let j = 0; j < px.length; j += 4) for (let k = 0; k < 3; k++) px[j + k] = Math.min(cap, px[j + k]);
    indirect.needsUpdate = true;
    const gen = new T.PMREMGenerator(renderer);
    environment = gen.fromEquirectangular(indirect);
    gen.dispose();
    indirect.dispose();
    scene.environment = environment.texture;
    scene.environmentRotation.y = scene.backgroundRotation.y;
    scene.environmentIntensity = 0.83;
    const azimuth = T.MathUtils.degToRad(36.2) - scene.backgroundRotation.y;
    const elevation = T.MathUtils.degToRad(29.0);
    const sunDir = new T.Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
    (u.raySunDirection.value as T.Vector3).copy(sunDir);
    scene.add(new T.HemisphereLight(0xc7d9ff, 0x95816c, 0.43));
    const sun = new T.DirectionalLight(0xffe0b9, 2.72);
    sun.position.copy(target).addScaledVector(sunDir, radius * 3);
    sun.target.position.copy(target);
    scene.add(sun, sun.target);
    sun.castShadow = true;
    const shadowSize = Math.min(3072, renderer.capabilities.maxTextureSize);
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    sun.shadow.normalBias = ((radius * 2.24) / shadowSize) * 0.72;
    sun.shadow.bias = -0.00065;
    sun.shadow.radius = 1.3;
    Object.assign(sun.shadow.camera, { left: -radius * 1.12, right: radius * 1.12, top: radius * 1.12, bottom: -radius * 1.12, near: radius * 0.45, far: radius * 5.6 });
    sun.shadow.camera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;

    // ---- grass floor fading into the fog
    floorMaterial = new T.MeshStandardMaterial({ color: 0x837d57, roughness: 1, metalness: 0, transparent: true, depthWrite: false });
    const grass = surfaces.get("vegetation");
    floorMaterial.onBeforeCompile = (shader) => {
      if (grass) projectSurface(shader, grass);
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
        ${grass ? "" : "vec3 wp=cameraPosition-vViewPosition*mat3(viewMatrix);"}
        diffuseColor.a*=1.-smoothstep(${(overall * 0.67).toFixed(2)},${(overall * 1.85).toFixed(2)},length(wp.xz));
        #include <opaque_fragment>`
      );
    };
    const plane = new T.Mesh(new T.PlaneGeometry(overall * 9, overall * 9), floorMaterial);
    geometries.add(plane.geometry);
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(target.x, bounds.min.y - 0.12, target.z);
    plane.receiveShadow = true;
    scene.add(plane);
    scene.fog = new T.FogExp2(0xc4c9c8, 0.42 / Math.max(overall, radius));

    // ---- camera: the baked campus view (same opening pose as the DevCon viewer)
    const home = () => {
      if (manifest.camera) {
        camera.position.fromArray(manifest.camera.eye);
        controls.target.fromArray(manifest.camera.target);
        camera.fov = manifest.camera.fov;
      } else {
        camera.position.copy(target).addScaledVector(new T.Vector3(0.98, 0.33, 0.55).normalize(), radius * 3);
        controls.target.copy(target);
      }
      camera.updateProjectionMatrix();
      controls.update();
    };
    controls.zoomToCursor = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 0.7;
    controls.maxDistance = overall * 3.7;
    camera.near = Math.max(0.07, radius * 0.00055);
    camera.far = overall * 35;
    home();
    let lastWidth = 0;
    let lastHeight = 0;
    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      if (w === lastWidth && h === lastHeight) return;
      lastWidth = w;
      lastHeight = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      interact();
    };
    controls.addEventListener("start", () => {
      gesture = true;
      interact();
    });
    controls.addEventListener("change", interact);
    controls.addEventListener("end", () => {
      gesture = false;
      interact();
    });
    observer = new ResizeObserver(() => {
      if (active && host.clientWidth) resize();
    });
    observer.observe(host);

    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const device = String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const family = /NVIDIA|Intel|AMD|Radeon|Apple|SwiftShader|llvmpipe/i.exec(device)?.[0];
    const gpuLabel = family || "WebGL 2";
    const c = manifest.counts;
    const rendererLabel = `Three.js · WebGL 2 · sol trazado e iluminación indirecta · ${device} · ${c.fragments.toLocaleString("es-MX")} fragmentos · ${Math.round(c.triangles).toLocaleString("es-MX")} triángulos`;

    report("Preparando la iluminación…");
    await nextTask();
    active = true;
    resize();
    detail(true);
    await renderer.compileAsync(scene, camera);
    if (disposed) throw new Error("cancelado");
    report("Preparando el primer cuadro…");
    await nextTask();
    render();
    if (shaderFault) throw new Error("Este navegador no pudo compilar los shaders de iluminación.");

    // Keep sky, materials and shadow maps interactive while the driver compiles the heavier ray permutations.
    const prepareRays = async () => {
      const variants = new Set<string>();
      for (const obj of building.children as T.Mesh[]) {
        const traced = rayMaterials.get(obj.material as T.Material);
        if (!traced) continue;
        const signature = traced.uuid + "/" + Boolean((obj as unknown as T.InstancedMesh).isInstancedMesh);
        if (variants.has(signature)) continue;
        variants.add(signature);
        if (!active || gesture || playing)
          await new Promise<void>((resolve) => {
            resumeRayCompile = resolve;
          });
        if (disposed) return;
        const probe = new T.Mesh(obj.geometry, traced);
        if ((obj as unknown as T.InstancedMesh).isInstancedMesh) {
          (probe as unknown as { isInstancedMesh: boolean }).isInstancedMesh = true;
          (probe as unknown as T.InstancedMesh).instanceColor = (obj as unknown as T.InstancedMesh).instanceColor;
          (probe as unknown as T.InstancedMesh).morphTexture = (obj as unknown as T.InstancedMesh).morphTexture;
        }
        await renderer.compileAsync(probe, camera, scene);
        if (disposed) return;
        if (shaderFault) throw new Error("El shader de iluminación trazada no compiló.");
        await nextTask();
      }
      for (const obj of building.children as T.Mesh[]) {
        const traced = rayMaterials.get(obj.material as T.Material);
        if (traced) obj.material = traced;
      }
      rayReady = true;
      lightingStatus = "";
      if (active) {
        report("");
        if (!playing && !gesture) fadeRays(1);
      }
    };
    startRayCompile = () =>
      void prepareRays().catch((e) => {
        lightingStatus = "Sombras solares activas · iluminación trazada no disponible";
        if (active) report(lightingStatus);
        console.warn("[Secuencia] ray lighting", e);
      });
    report(lightingStatus);

    return {
      dispose,
      rendererLabel,
      gpuLabel,
      get lightingStatus() {
        return lightingStatus;
      },
      get fps() {
        return fps;
      },
      setNavigation(mode) {
        const pan = mode === "pan";
        controls.mouseButtons.LEFT = pan ? T.MOUSE.PAN : T.MOUSE.ROTATE;
        controls.mouseButtons.RIGHT = pan ? T.MOUSE.ROTATE : T.MOUSE.PAN;
        controls.touches.ONE = pan ? T.TOUCH.PAN : T.TOUCH.ROTATE;
      },
      resetView() {
        home();
        interact();
      },
      suspend() {
        active = false;
        playing = false;
        gesture = false;
        until = 0;
        clearTimeout(refine);
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
      },
      resume() {
        active = true;
        resize();
        interact();
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        render();
      },
      resetSequence(next, enabled) {
        playing = false;
        until = 0;
        u.settledAt.value = clock();
        u.lastStep.value = next;
        leavingBatches.length = 0;
        seq.fill(0);
        for (const item of world.items) seq[item.slot * 4] = enabled(item) ? item.rank : 1e9;
        for (const batch of drawBatches) {
          // A draw prefix may hold hidden instances (the shader masks those). Suffix minima keep the prefix correct for
          // every ordering without copying instance matrices, mesh indices or BVH data.
          let minimum = Infinity;
          for (let i = batch.slots.length - 1; i >= 0; i--) {
            minimum = Math.min(minimum, world.items[batch.slots[i]].rank);
            if ((batch.obj as T.InstancedMesh).isInstancedMesh) batch.ranks[i] = minimum;
          }
          batch.ranks[0] = minimum;
        }
        cullBatches(next);
        tex.needsUpdate = true;
        renderer.shadowMap.needsUpdate = true;
        interact();
      },
      beginPlayback() {
        playing = true;
        lastMove = clock();
        interact();
      },
      settle() {
        if (!playing) return;
        playing = false;
        interact();
      },
      move(previous, next, animated) {
        playing = animated;
        const now = clock();
        u.lastStep.value = next;
        if (animated && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const span = Math.min(0.06, now - lastMove);
          const delta = next - previous;
          const sign = Math.sign(delta);
          for (let i = Math.min(previous, next); i < Math.max(previous, next); i++) {
            const stamp = now - (1 - (i + 0.5 - previous) / delta) * span;
            for (const slot of world.steps[i].ids) {
              const k = slot * 4;
              const old = seq[k + 1];
              // A direction change can catch an element mid-reveal: continue from its current fraction.
              const inFlight = Math.abs(old) > u.settledAt.value && now - Math.abs(old) < REVEAL_SECONDS;
              const from = inFlight ? T.MathUtils.clamp(seq[k + 2] + (Math.sign(old) * (now - Math.abs(old))) / REVEAL_SECONDS, 0, 1) : sign > 0 ? 0 : 1;
              seq[k + 1] = sign * (inFlight ? now : stamp);
              seq[k + 2] = from;
            }
          }
          tex.needsUpdate = true;
          until = now + REVEAL_SECONDS + 0.002;
          if (sign < 0) leavingBatches.push({ rank: previous, end: until });
        } else {
          leavingBatches.length = 0;
          until = 0;
          u.settledAt.value = now;
        }
        cullBatches(leavingBatches.reduce((peak, b) => Math.max(peak, b.rank), next));
        lastMove = now;
        renderer.shadowMap.needsUpdate = true;
        interact();
      },
      setVisible(items, enabled) {
        for (const item of items) seq[item.slot * 4] = enabled(item) ? item.rank : 1e9;
        tex.needsUpdate = true;
        renderer.shadowMap.needsUpdate = true;
        interact();
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
