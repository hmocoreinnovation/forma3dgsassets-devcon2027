import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as pc from "playcanvas";
import {
  AlertCircle,
  AlertTriangle,
  Cpu,
  Home,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  datasetFileUrl,
  getDatasetJson,
  getMachineGpus,
  listDatasetFiles,
  VizApiError,
  type DatasetFile,
} from "@/lib/visualization/api";
import { buildGpuProfile, probeActiveGpu, type GpuProfile, type QualityTier } from "@/lib/visualization/gpuProfile";
import { fetchDatasetFile } from "@/lib/visualization/splatCache";
import GpuPreferenceBanner from "./GpuPreferenceBanner";
import {
  ControlsPopover,
  HUD_ICON_BUTTON,
  HUD_PANEL,
  mb,
  SheetButton,
  shortGpu,
  STAGE_CLASS,
  StageLoader,
  ViewerSheet,
  type LoadStep,
  type Readout,
} from "./viewerChrome";
import { cameraZone, layerWanted, type SceneView, type SplatScene } from "@/lib/visualization/splatScene";

/*
 * Gaussian splat viewer for datasets stored in ACC (Visualization/<dataset>: scene.json + PlayCanvas .compressed.ply).
 * Port of the HMO presenter (C:/LECG/Splats_work/HMO/present/index.html, tested on an RTX 5070 Ti laptop 2026-11-06):
 * free fly + animated views, tour, room labels, and layers that swap when the camera crosses the building walls.
 * Quality follows the graphics card the browser really uses (lib/visualization/gpuProfile.ts).
 */

export type SplatViewerHandle = { toggleFullscreen: () => void };

type Props = {
  dataset: string;
  name: string;
  description?: string;
  className?: string;
};

type LayerLoad = { got: number; total: number; fromCache: boolean; done: boolean; splats: number };

const TIER_KEY = (dataset: string) => `hub3dgs.tier.${dataset}`;
const FPS_FLOOR = 20;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function errorText(err: any): string {
  const status = err?.status ?? (err instanceof VizApiError ? err.status : undefined);
  if (status === 401) return "Tu sesión del Hub expiró. Vuelve a iniciar sesión para ver el modelo.";
  if (status === 404) return "No se encontró el modelo en la carpeta de visualización de ACC.";
  if (err?.name === "TypeError") return "No se pudo conectar con el servidor del Hub (localhost:3001).";
  return err?.message || "No se pudo cargar el modelo.";
}

const SplatViewer = forwardRef<SplatViewerHandle, Props>(({ dataset, name, description, className }, ref) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const fadeRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<{
    flyTo: (v: SceneView, seconds?: number) => void;
    startTour: () => void;
    stopTour: () => void;
    setLayerTicked: (id: string, on: boolean) => void;
    home: () => void;
  } | null>(null);

  const [scene, setScene] = useState<SplatScene | null>(null);
  const [files, setFiles] = useState<Record<string, DatasetFile>>({});
  const [profile, setProfile] = useState<GpuProfile | null>(null);
  const [tier, setTier] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deviceLost, setDeviceLost] = useState(false);
  const [loads, setLoads] = useState<Record<string, LayerLoad>>({});
  const [ready, setReady] = useState(false);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [activeView, setActiveView] = useState<number>(-1);
  const [tourOn, setTourOn] = useState(false);
  const [caption, setCaption] = useState<{ i: number; label: string; note?: string } | null>(null);
  const [beat, setBeat] = useState<{ i: number; ms: number; n: number } | null>(null);
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1180);
  const [stats, setStats] = useState<{ fps: number; splats: number }>({ fps: 0, splats: 0 });
  const [lowFps, setLowFps] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [retry, setRetry] = useState(0);

  // ------------------------------------------------------------------ 1. scene, file versions and graphics card
  useEffect(() => {
    let cancelled = false;
    setScene(null);
    setSetupError(null);
    setReady(false);
    (async () => {
      try {
        const active = probeActiveGpu();
        const [machine, list, sceneJson] = await Promise.all([
          getMachineGpus(),
          listDatasetFiles(dataset),
          getDatasetJson<SplatScene>(dataset, "scene.json"),
        ]);
        if (cancelled) return;
        const prof = buildGpuProfile(active, machine);
        const tiers = Object.keys(sceneJson.tiers || {});
        if (!tiers.length) throw new Error("scene.json no define niveles de calidad.");
        const saved = localStorage.getItem(TIER_KEY(dataset));
        const chosen = saved && tiers.includes(saved) ? saved : tiers.includes(prof.recommended) ? prof.recommended : tiers[tiers.length - 1];
        setFiles(Object.fromEntries(list.map((f) => [f.name, f])));
        setProfile(prof);
        setScene(sceneJson);
        setTier(chosen);
      } catch (err) {
        if (!cancelled) setSetupError(errorText(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataset, retry]);

  const tierDef = scene && tier ? scene.tiers[tier] : null;

  // ------------------------------------------------------------------ 2. engine, per scene + quality tier
  useEffect(() => {
    if (!scene || !tierDef || !hostRef.current || !frameRef.current) return;
    const host = hostRef.current;
    const frame = frameRef.current;
    const abort = new AbortController();
    let destroyed = false;

    setReady(false);
    setLoadError(null);
    setDeviceLost(false);
    setLowFps(false);
    setActiveView(-1);
    setTourOn(false);
    const initialTicked = Object.fromEntries(tierDef.layers.map((l) => [l.id, l.visible !== false]));
    setTicked(initialTicked);
    const tickedNow: Record<string, boolean> = { ...initialTicked };
    setLoads(Object.fromEntries(tierDef.layers.map((l) => [l.id, { got: 0, total: 0, fromCache: false, done: false, splats: 0 }])));

    const canvas = document.createElement("canvas");
    canvas.className = "block w-full h-full outline-none cursor-grab";
    host.appendChild(canvas);

    const [ox, oy, oz] = scene.origin_cm;
    const toDisplay = (ue: number[]) => new pc.Vec3((ue[0] - ox) / 100, (ue[2] - oz) / 100, (ue[1] - oy) / 100);

    const app = new pc.Application(canvas, {
      // keys only while the viewer has focus, so typing in the Hub's search boxes never moves the camera
      keyboard: new pc.Keyboard(frame),
      graphicsDeviceOptions: { antialias: false, powerPreference: "high-performance" },
    });
    app.setCanvasFillMode(pc.FILLMODE_NONE);
    app.setCanvasResolution(pc.RESOLUTION_AUTO);
    const resize = () => {
      if (!destroyed) app.resizeCanvas(host.clientWidth, host.clientHeight);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    const bg = scene.background || [0.8, 0.85, 0.9];
    const bgOut = new pc.Color(bg[0], bg[1], bg[2]);
    const bgIn = scene.background_inside ? new pc.Color(...scene.background_inside) : bgOut;
    const camera = new pc.Entity("camera");
    camera.addComponent("camera", { clearColor: bgOut, fov: scene.fov || 60, nearClip: 0.05, farClip: 20000 });
    app.root.addChild(camera);
    app.graphicsDevice.on("devicelost", () => !destroyed && setDeviceLost(true));
    app.start();

    // camera: free fly + animated views
    const cam = { pos: new pc.Vec3(0, 50, 120), yaw: 0, pitch: -20 };
    const aim = (from: pc.Vec3, to: pc.Vec3) => {
      const d = new pc.Vec3().sub2(to, from);
      return { yaw: Math.atan2(-d.x, -d.z) * pc.math.RAD_TO_DEG, pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) * pc.math.RAD_TO_DEG };
    };
    let anim: { t: number; dur: number; p0: pc.Vec3; p1: pc.Vec3; y0: number; y1: number; q0: number; q1: number } | null = null;
    let capTimer = 0;
    const flyTo = (view: SceneView, seconds = 3.2) => {
      const pos = toDisplay(view.cam);
      const a = aim(pos, toDisplay(view.look));
      let dy = a.yaw - cam.yaw;
      dy -= 360 * Math.round(dy / 360);
      anim = { t: 0, dur: seconds, p0: cam.pos.clone(), p1: pos, y0: cam.yaw, y1: cam.yaw + dy, q0: cam.pitch, q1: a.pitch };
      setActiveView(scene.views.indexOf(view));
      setCaption({ i: scene.views.indexOf(view), label: view.label, note: view.note });
      window.clearTimeout(capTimer);
      capTimer = window.setTimeout(() => !destroyed && setCaption(null), 3800);
    };
    let tour = false;
    let tourTimer = 0;
    let tourIdx = 0;
    const stepTour = () => {
      if (!tour || destroyed) return;
      const i = tourIdx % scene.views.length;
      const v = scene.views[i];
      const ms = ((v.fly || 4.5) + (v.hold || 5)) * 1000;
      setBeat({ i, ms, n: tourIdx++ });
      flyTo(v, v.fly || 4.5);
      tourTimer = window.setTimeout(stepTour, ms);
    };
    const startTour = () => {
      tour = true;
      setTourOn(true);
      stepTour();
    };
    const stopTour = () => {
      if (!tour) return;
      tour = false;
      window.clearTimeout(tourTimer);
      setTourOn(false);
      setBeat(null);
    };

    let dragging = false;
    let last: [number, number] = [0, 0];
    const onDown = (e: PointerEvent) => {
      dragging = true;
      last = [e.clientX, e.clientY];
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
      frame.focus({ preventScroll: true });
      stopTour();
      anim = null;
    };
    const onUp = (e: PointerEvent) => {
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      canvas.style.cursor = "";
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      cam.yaw -= (e.clientX - last[0]) * 0.18;
      cam.pitch = pc.math.clamp(cam.pitch - (e.clientY - last[1]) * 0.18, -89, 89);
      last = [e.clientX, e.clientY];
    };
    const speed = scene.speed || 12;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopTour();
      anim = null;
      cam.pos.add(camera.forward.clone().mulScalar(-Math.sign(e.deltaY) * Math.max(1.5, speed * 0.35)));
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    const kb = app.keyboard!;
    app.on("update", (dt: number) => {
      if (anim) {
        anim.t = Math.min(1, anim.t + dt / anim.dur);
        const k = ease(anim.t);
        cam.pos.lerp(anim.p0, anim.p1, k);
        cam.yaw = pc.math.lerp(anim.y0, anim.y1, k);
        cam.pitch = pc.math.lerp(anim.q0, anim.q1, k);
        if (anim.t >= 1) anim = null;
      } else {
        const fast = kb.isPressed(pc.KEY_SHIFT) ? 4 : 1;
        const mv = new pc.Vec3();
        if (kb.isPressed(pc.KEY_W) || kb.isPressed(pc.KEY_UP)) mv.add(camera.forward);
        if (kb.isPressed(pc.KEY_S) || kb.isPressed(pc.KEY_DOWN)) mv.sub(camera.forward);
        if (kb.isPressed(pc.KEY_D) || kb.isPressed(pc.KEY_RIGHT)) mv.add(camera.right);
        if (kb.isPressed(pc.KEY_A) || kb.isPressed(pc.KEY_LEFT)) mv.sub(camera.right);
        if (kb.isPressed(pc.KEY_E)) mv.y += 1;
        if (kb.isPressed(pc.KEY_Q)) mv.y -= 1;
        if (mv.lengthSq() > 0) {
          stopTour();
          cam.pos.add(mv.normalize().mulScalar(speed * fast * dt));
        }
      }
      camera.setPosition(cam.pos);
      camera.setEulerAngles(cam.pitch, cam.yaw, 0);
    });

    // start pose
    const start = scene.views.find((v) => v.label === scene.start) || scene.views[0];
    if (start) {
      const sp = toDisplay(start.cam);
      const sa = aim(sp, toDisplay(start.look));
      cam.pos.copy(sp);
      cam.yaw = sa.yaw;
      cam.pitch = sa.pitch;
    }

    // layers: inside / outside swap, with a short dip when the camera crosses a wall
    const entities: Record<string, pc.Entity> = {};
    let wasInside: boolean | null = null;
    const zoneNow = () => cameraZone(scene.envelope, cam.pos.x * 100 + ox, cam.pos.z * 100 + oy, cam.pos.y * 100 + oz);
    app.on("update", () => {
      const zone = zoneNow();
      if (zone.inside !== wasInside) {
        camera.camera!.clearColor = zone.inside ? bgIn : bgOut;
        if (wasInside !== null && fadeRef.current) {
          const f = fadeRef.current;
          f.style.transition = "none";
          f.style.opacity = "0.9";
          requestAnimationFrame(() => {
            f.style.transition = "opacity .7s";
            f.style.opacity = "0";
          });
        }
        wasInside = zone.inside;
      }
      for (const L of tierDef.layers) {
        const e = entities[L.id];
        if (!e) continue;
        const want = tickedNow[L.id] !== false && layerWanted(L.show, zone);
        if (e.enabled !== want) e.enabled = want;
      }
    });

    // labels: shown on their side of the walls, within max_m, faded with distance
    const labelHost = labelsRef.current;
    const labelEls = (scene.labels || []).map((L) => {
      const el = document.createElement("div");
      // a pill on a short leader line, pinned to the point it names
      el.className =
        "absolute hidden -translate-x-1/2 -translate-y-[calc(100%+14px)] whitespace-nowrap rounded-lg border border-white/15 bg-[#0F1B2A]/85 px-2.5 py-1 text-[12px] font-semibold text-white shadow-[0_6px_16px_-6px_rgba(4,10,18,0.8)] backdrop-blur pointer-events-none";
      const stem = document.createElement("span");
      stem.className = "absolute left-1/2 top-full h-[14px] w-px -translate-x-1/2 bg-white/60";
      const pin = document.createElement("span");
      pin.className = "absolute left-1/2 top-[calc(100%+14px)] h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#E65A28] ring-2 ring-white/80";
      el.appendChild(stem);
      el.appendChild(pin);
      el.appendChild(document.createTextNode(L.text));
      if (L.sub) {
        const small = document.createElement("small");
        small.className = "ml-1.5 font-medium text-white/60";
        small.textContent = L.sub;
        el.appendChild(small);
      }
      labelHost?.appendChild(el);
      return { L, el, pos: toDisplay(L.at) };
    });
    const sp3 = new pc.Vec3();
    app.on("postrender", () => {
      const zone = zoneNow();
      const w = host.clientWidth;
      const h = host.clientHeight;
      for (const o of labelEls) {
        const side = o.L.where || "always";
        const max = o.L.max_m || 150;
        const dist = cam.pos.distance(o.pos);
        let show = (side === "always" || (side === "inside") === zone.inside) && dist < max;
        if (show) {
          camera.camera!.worldToScreen(o.pos, sp3);
          show = sp3.z > 0 && sp3.x > -50 && sp3.y > -50 && sp3.x < w + 50 && sp3.y < h + 50;
          if (show) {
            o.el.style.left = `${sp3.x}px`;
            o.el.style.top = `${sp3.y}px`;
            o.el.style.opacity = String(Math.min(1, (max - dist) / (max * 0.3)));
          }
        }
        o.el.style.display = show ? "block" : "none";
      }
    });

    // frame rate: shown twice a second; a sustained low rate on the high tier suggests the light one
    let frames = 0;
    let acc = 0;
    let slowWindows = 0;
    let loadedSplats = 0;
    let allLoaded = false;
    app.on("update", (dt: number) => {
      frames++;
      acc += dt;
      if (acc >= 2) {
        const fps = frames / acc;
        setStats({ fps: Math.round(fps), splats: loadedSplats });
        if (allLoaded && tier !== "ligera") {
          slowWindows = fps < FPS_FLOOR ? slowWindows + 1 : 0;
          if (slowWindows >= 3) setLowFps(true);
        }
        frames = 0;
        acc = 0;
      }
    });

    engineRef.current = {
      flyTo: (v, s) => {
        stopTour();
        flyTo(v, s);
      },
      startTour,
      stopTour,
      setLayerTicked: (id, on) => {
        tickedNow[id] = on;
      },
      home: () => {
        stopTour();
        if (start) flyTo(start, 2.4);
      },
    };

    // load every layer of the tier: from the local copy when the ACC version is unchanged, else streamed from ACC
    const loadLayer = (L: (typeof tierDef.layers)[number]) =>
      new Promise<void>(async (resolve, reject) => {
        try {
          const file = files[L.file];
          const { response, fromCache } = await fetchDatasetFile(
            datasetFileUrl(dataset, L.file),
            dataset,
            L.file,
            file?.versionId ?? null,
            abort.signal
          );
          if (destroyed) return resolve();
          setLoads((s) => ({ ...s, [L.id]: { ...s[L.id], fromCache, total: Number(response.headers.get("content-length") || file?.size || 0) } }));
          // the url only tells the engine which parser to use (.ply); the bytes come from `contents`
          const asset = new pc.Asset(L.id, "gsplat", { url: `${L.file}`, contents: response as any } as any);
          let lastTick = 0;
          asset.on("progress", (got: number, total: number) => {
            const now = performance.now();
            if (now - lastTick < 150 && got < total) return;
            lastTick = now;
            if (!destroyed) setLoads((s) => ({ ...s, [L.id]: { ...s[L.id], got, total: total || s[L.id].total } }));
          });
          asset.on("load", () => {
            if (destroyed) return resolve();
            const e = new pc.Entity(L.id);
            e.addComponent("gsplat", { asset });
            e.setLocalEulerAngles(0, 0, scene.turnZ ?? 180); // files are baked for SuperSplat's 180-degree import turn
            e.enabled = false; // the zone rule enables it on the next frame
            app.root.addChild(e);
            entities[L.id] = e;
            const res = asset.resource as any;
            const n = res?.numSplats ?? res?.splatData?.numSplats ?? L.splats ?? 0;
            loadedSplats += n;
            setLoads((s) => ({ ...s, [L.id]: { ...s[L.id], done: true, splats: n, got: s[L.id].total || s[L.id].got } }));
            resolve();
          });
          asset.on("error", (err: any) => reject(new Error(`${L.label}: ${err}`)));
          app.assets.add(asset);
          app.assets.load(asset);
        } catch (err) {
          reject(err);
        }
      });

    Promise.all(tierDef.layers.map(loadLayer))
      .then(() => {
        if (destroyed) return;
        allLoaded = true;
        setReady(true);
        setStats({ fps: 0, splats: loadedSplats });
      })
      .catch((err) => {
        if (destroyed || abort.signal.aborted) return;
        console.error("[3DGS] load failed", err);
        setLoadError(errorText(err));
      });

    return () => {
      destroyed = true;
      abort.abort();
      window.clearTimeout(tourTimer);
      window.clearTimeout(capTimer);
      engineRef.current = null;
      ro.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("wheel", onWheel);
      for (const o of labelEls) o.el.remove();
      try {
        app.destroy();
      } catch (err) {
        console.warn("[3DGS] destroy", err);
      }
      canvas.remove();
    };
    // files is set together with scene; dataset changes reset scene first
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, tier, tierDef]);

  // ------------------------------------------------------------------ fullscreen + keyboard
  const toggleFullscreen = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.().then(() => el.focus({ preventScroll: true }));
  }, []);
  useImperativeHandle(ref, () => ({ toggleFullscreen }), [toggleFullscreen]);
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    if (!ready || !scene) return;
    if (e.code === "Space") tourOn ? engineRef.current?.stopTour() : engineRef.current?.startTour();
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= scene.views.length) engineRef.current?.flyTo(scene.views[n - 1]);
  };

  const chooseTier = (t: string) => {
    if (t === tier) return;
    localStorage.setItem(TIER_KEY(dataset), t);
    setTier(t);
  };

  // ------------------------------------------------------------------ view
  const tierKeys = scene ? Object.keys(scene.tiers) : [];
  const layerRows = tierDef?.layers || [];
  const loadRows = Object.values(loads);
  const allLayersIn = layerRows.length > 0 && layerRows.every((L) => loads[L.id]?.done);
  const fromCache = loadRows.length > 0 && loadRows.every((r) => r.fromCache);
  const activeGpuName = profile?.active?.name || "";
  const failure = deviceLost
    ? "La tarjeta gráfica se reinició, por falta de memoria de video o por un cambio de controlador. La calidad Ligera usa menos memoria."
    : setupError || loadError;
  const recommendedLabel = profile && scene?.tiers[profile.recommended]?.label;

  const loaderSteps: LoadStep[] = [
    {
      label: "Tarjeta gráfica",
      state: profile ? "done" : "active",
      detail: profile ? `${activeGpuName || "WebGL"}${tierDef ? ` · calidad ${tierDef.label.toLowerCase()}` : ""}` : "detectando",
    },
    ...(layerRows.length
      ? layerRows.map<LoadStep>((L) => {
          const s = loads[L.id];
          const pct = s?.done ? 100 : s?.total ? Math.round((100 * s.got) / s.total) : 0;
          return {
            label: L.label,
            state: s?.done ? "done" : s?.total ? "active" : "wait",
            tag: s?.fromCache ? "copia local" : undefined,
            detail: s?.done ? `${((s.splats || L.splats || 0) / 1e6).toFixed(1)} M splats` : s?.total ? `${mb(s.got)} / ${mb(s.total)} MB` : "en espera",
            pct: s?.total ? pct : undefined,
          };
        })
      : [{ label: "Modelo en ACC", state: "active" as const, detail: "leyendo la carpeta" }]),
    { label: "Escena", state: allLayersIn ? "active" : "wait", detail: allLayersIn ? "preparando" : undefined },
  ];

  const readouts: Readout[] = [
    { label: "Origen", value: scene?.subtitle || "Unreal Engine 5.8 · ACC", title: scene?.pipeline },
    { label: "Calidad", value: tierDef ? tierDef.label : "…", title: tierDef?.detail },
    { label: "Splats", value: stats.splats ? `${(stats.splats / 1e6).toFixed(1)} M` : "…" },
    {
      label: "Rendimiento",
      value: ready ? (stats.fps ? `${stats.fps} fps` : "midiendo") : "…",
      testId: "splat-stats",
      tone: ready && stats.fps && stats.fps < FPS_FLOOR ? "warn" : "default",
    },
    { label: "Tarjeta gráfica", value: activeGpuName ? shortGpu(activeGpuName) : "detectando", title: activeGpuName },
    { label: "Datos", value: ready ? (fromCache ? "copia local" : "ACC") : "…", title: "Copia local mientras la versión en ACC no cambie" },
  ];

  return (
    <ViewerSheet
      kind="Visualizador 3DGS · Gaussian splatting"
      name={name}
      description={description}
      className={className}
      banner={<GpuPreferenceBanner profile={profile} />}
      readouts={readouts}
      actions={
        <SheetButton primary onClick={toggleFullscreen} title="Pantalla completa (Esc para salir)">
          <Maximize2 className="h-4 w-4" /> Pantalla completa
        </SheetButton>
      }
    >
      <div ref={frameRef} tabIndex={0} onKeyDown={onKeyDown} className={STAGE_CLASS(fullscreen)} aria-label="Vista 3D del modelo">
        <div ref={hostRef} className="absolute inset-0" />
        <div ref={labelsRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
        <div ref={fadeRef} className="pointer-events-none absolute inset-0 bg-[#f2efe8] opacity-0" />

        {/* chapter card of the current view */}
        {scene && (
          <div
            aria-live="polite"
            className={cn(
              HUD_PANEL,
              "pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 px-5 py-2.5 text-center transition-[opacity,transform] duration-500",
              caption ? "translate-y-0 opacity-100" : "-translate-y-2 opacity-0"
            )}
          >
            {caption && (
              <>
                <p className="text-[12px] font-semibold tabular-nums text-[#F28A5E]">
                  Vista {caption.i + 1} de {scene.views.length}
                </p>
                <p className="text-lg font-extrabold leading-tight">{caption.label}</p>
                {caption.note && <p className="text-[12px] text-white/60">{caption.note}</p>}
              </>
            )}
          </div>
        )}

        {/* top-left: tools (+ title in fullscreen) */}
        {scene && ready && (
          <div className="absolute left-3 top-3 flex flex-col items-start gap-2">
            <div className={cn(HUD_PANEL, "flex items-center gap-1 rounded-xl p-1")}>
              <button type="button" onClick={() => engineRef.current?.home()} className={HUD_ICON_BUTTON} title="Vista inicial" aria-label="Vista inicial">
                <Home className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                className={HUD_ICON_BUTTON}
                title={fullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
                aria-label={fullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
              >
                {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
            </div>
            {fullscreen && (
              <div className={cn(HUD_PANEL, "max-w-sm px-4 py-3")}>
                <p className="text-[12px] font-semibold text-[#E65A28]">Gaussian splatting · Unreal Engine 5.8</p>
                <p className="text-lg font-extrabold leading-tight">{scene.title}</p>
                {scene.subtitle && <p className="mt-0.5 text-[12px] text-white/55">{scene.subtitle}</p>}
              </div>
            )}
          </div>
        )}

        {/* right: quality + layers */}
        {scene && tierDef && ready && (
          <aside className={cn(HUD_PANEL, "absolute right-3 top-3 overflow-hidden", panelOpen ? "w-[272px]" : "w-auto")} aria-label="Calidad y capas">
            <div className={cn("flex items-center gap-2", panelOpen ? "px-4 pb-2 pt-3" : "p-1")}>
              {panelOpen && <p className="flex-1 text-sm font-bold">Calidad</p>}
              <button
                type="button"
                onClick={() => setPanelOpen((o) => !o)}
                aria-expanded={panelOpen}
                title={panelOpen ? "Ocultar el panel" : "Calidad y capas"}
                className={cn(HUD_ICON_BUTTON, !panelOpen && "flex w-auto items-center gap-2 px-2.5 text-[12px] font-semibold")}
              >
                {panelOpen ? (
                  <PanelRightClose className="h-4 w-4" />
                ) : (
                  <>
                    <SlidersHorizontal className="h-4 w-4" /> {tierDef.label}
                  </>
                )}
              </button>
            </div>
            {panelOpen && (
              <div className="px-4 pb-4">
                <div role="radiogroup" aria-label="Calidad" className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.05] p-1">
                  {tierKeys.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="radio"
                      aria-checked={t === tier}
                      onClick={() => chooseTier(t)}
                      title={scene.tiers[t].detail}
                      className={cn(
                        "rounded-lg px-2 py-1.5 text-[13px] font-semibold transition-colors duration-200 cursor-pointer",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70",
                        t === tier ? "bg-white text-[#173B59]" : "text-white/70 hover:text-white"
                      )}
                    >
                      {scene.tiers[t].label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[12px] leading-snug text-white/55">{tierDef.detail}</p>
                {recommendedLabel && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-medium text-white/70">
                    <Cpu className="h-3.5 w-3.5 text-[#F28A5E]" />
                    {tier === profile?.recommended ? "Recomendada para este equipo" : `Para este equipo se recomienda ${recommendedLabel}`}
                  </p>
                )}
                {lowFps && tier !== "ligera" && tierKeys.includes("ligera") && (
                  <button
                    type="button"
                    onClick={() => chooseTier("ligera")}
                    className="mt-2.5 flex w-full items-center gap-2 rounded-xl border border-amber-300/30 bg-amber-400/15 px-3 py-2 text-left text-[12px] font-semibold text-amber-100 hover:bg-amber-400/25 cursor-pointer"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                    Va por debajo de {FPS_FLOOR} fps. Cambiar a Ligera
                  </button>
                )}

                <div className="mt-3 border-t border-white/10 pt-3">
                  <p className="text-sm font-bold">Capas</p>
                  <ul className="mt-1.5 space-y-0.5">
                    {layerRows.map((L) => {
                      const on = ticked[L.id] !== false;
                      return (
                        <li key={L.id}>
                          <label className="relative flex cursor-pointer items-center gap-3 rounded-lg px-1 py-1.5 hover:bg-white/[0.04]">
                            <input
                              type="checkbox"
                              className="peer sr-only"
                              checked={on}
                              onChange={(e) => {
                                setTicked((s) => ({ ...s, [L.id]: e.target.checked }));
                                engineRef.current?.setLayerTicked(L.id, e.target.checked);
                              }}
                            />
                            <span
                              aria-hidden="true"
                              className={cn(
                                "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 peer-focus-visible:ring-2 peer-focus-visible:ring-[#E65A28]/70",
                                on ? "bg-[#E65A28]" : "bg-white/15"
                              )}
                            >
                              <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left] duration-200", on ? "left-[18px]" : "left-0.5")} />
                            </span>
                            <span className={cn("flex-1 text-[13px] font-medium", on ? "text-white/90" : "text-white/45")}>{L.label}</span>
                            <span className="text-[12px] tabular-nums text-white/50">
                              {loads[L.id]?.splats ? `${(loads[L.id].splats / 1e6).toFixed(1)} M` : "…"}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}
          </aside>
        )}

        {/* bottom: controls help + views rail + tour */}
        {scene && ready && (
          <div className="absolute inset-x-3 bottom-3 flex items-end gap-3">
            <ControlsPopover
              className="hidden shrink-0 md:block"
              groups={[
                { keys: ["Arrastrar"], label: "Mirar alrededor" },
                { keys: ["W", "A", "S", "D"], label: "Moverse" },
                { keys: ["Q", "E"], label: "Bajar / subir" },
                { keys: ["Shift"], label: "Más rápido" },
                { keys: ["Rueda"], label: "Avanzar / retroceder" },
                { keys: ["1", "…", String(Math.min(9, scene.views.length))], label: "Ir a una vista" },
                { keys: ["Espacio"], label: "Recorrido" },
              ]}
            />
            <nav aria-label="Vistas" className={cn(HUD_PANEL, "mx-auto flex max-w-full items-center gap-1 overflow-x-auto p-1.5 [scrollbar-width:none]")}>
              {scene.views.map((v, i) => {
                const on = i === activeView;
                return (
                  <button
                    key={v.label + i}
                    type="button"
                    onClick={() => engineRef.current?.flyTo(v)}
                    title={`Tecla ${i + 1}${v.note ? ` · ${v.note}` : ""}`}
                    aria-current={on ? "true" : undefined}
                    className={cn(
                      "relative inline-flex h-9 shrink-0 items-center gap-2 overflow-hidden rounded-xl pl-1.5 pr-3 text-[13px] font-semibold transition-colors duration-200 cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70",
                      on ? "bg-white text-[#173B59]" : "text-white/80 hover:bg-white/10 hover:text-white"
                    )}
                  >
                    <span
                      className={cn(
                        "grid h-6 min-w-[1.5rem] place-items-center rounded-lg text-[11px] font-bold tabular-nums",
                        on ? "bg-[#E65A28] text-white" : "bg-white/[0.08] text-white/60"
                      )}
                    >
                      {i + 1}
                    </span>
                    {v.label}
                    {tourOn && beat?.i === i && (
                      <span
                        key={beat.n}
                        aria-hidden="true"
                        className="viz-fill absolute inset-x-0 bottom-0 h-[3px] bg-[#E65A28]"
                        style={{ animationDuration: `${beat.ms}ms` }}
                      />
                    )}
                  </button>
                );
              })}
              <span className="mx-1 h-6 w-px shrink-0 bg-white/10" aria-hidden="true" />
              <button
                type="button"
                onClick={() => (tourOn ? engineRef.current?.stopTour() : engineRef.current?.startTour())}
                aria-pressed={tourOn}
                title="Recorrido automático por todas las vistas (Espacio)"
                className={cn(
                  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-bold transition-colors duration-200 active:scale-[0.97] cursor-pointer",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70",
                  tourOn ? "bg-white/10 text-white hover:bg-white/15" : "bg-[#E65A28] text-white hover:bg-[#F06B3B]"
                )}
              >
                {tourOn ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {tourOn ? "Detener" : "Recorrido"}
              </button>
            </nav>
          </div>
        )}

        {/* loading / errors */}
        {(!ready || failure) && (
          <StageLoader
            kind="Gaussian splatting · Unreal Engine 5.8"
            title={scene?.title || name}
            subtitle={scene?.subtitle || description}
            steps={loaderSteps}
            error={
              failure && (
                <>
                  <p className="flex gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                    {failure}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setLoadError(null);
                        setDeviceLost(false);
                        setRetry((r) => r + 1);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[13px] font-semibold text-[#173B59] hover:bg-slate-100 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Volver a intentar
                    </button>
                    {(deviceLost || loadError) && tier !== "ligera" && tierKeys.includes("ligera") && (
                      <button
                        type="button"
                        onClick={() => chooseTier("ligera")}
                        className="rounded-xl bg-[#E65A28] px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-[#F06B3B] cursor-pointer"
                      >
                        Abrir en calidad Ligera
                      </button>
                    )}
                  </div>
                </>
              )
            }
            note="La primera apertura descarga el modelo desde ACC. Las siguientes abren al instante mientras la versión en ACC no cambie."
          />
        )}
      </div>
    </ViewerSheet>
  );
});

SplatViewer.displayName = "SplatViewer";
export default SplatViewer;
