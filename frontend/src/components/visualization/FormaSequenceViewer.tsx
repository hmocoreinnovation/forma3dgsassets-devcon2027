import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  AlertCircle,
  Box,
  Boxes,
  Check,
  Hand,
  Home,
  ListOrdered,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  PanelRightClose,
  Pause,
  Play,
  Plus,
  Rewind,
  Rotate3d,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getMachineGpus } from "@/lib/visualization/api";
import { buildGpuProfile, probeActiveGpu, type GpuProfile } from "@/lib/visualization/gpuProfile";
import {
  extractLiveSequenceWorld,
  extractThreeModelFromAps,
  LIVE_SEQUENCE_PRESETS,
  selectLiveSequence,
  type ExtractedThreeModel,
  type LiveSequenceWorld,
} from "@/lib/visualization/sequence/liveApsSequence";
import GpuPreferenceBanner from "./GpuPreferenceBanner";
import {
  ControlsPopover,
  HUD_ICON_BUTTON,
  HUD_PANEL,
  STAGE_CLASS,
  StageLoader,
  type LoadStep,
} from "./viewerChrome";

const API_BASE = "http://localhost:3001";
const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
const digit = new Intl.NumberFormat("es-MX");

export type ViewerEngine = "forma" | "threejs";

interface FormaSequenceViewerProps {
  urn: string;
  projectName: string;
  fileName: string;
  versionNumber?: number;
  sequenceParameter?: string;
  description?: string;
  className?: string;
  defaultEngine?: ViewerEngine;
  headerExtraActions?: React.ReactNode;
}

function formatUrnForViewer(rawInput: string): string {
  if (!rawInput) return "";
  let str = rawInput.trim();

  const toUrlSafeBase64 = (s: string) =>
    btoa(unescape(encodeURIComponent(s)))
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");

  if (
    str.startsWith("urn:") &&
    (str.includes(":dm.") || str.includes(":fs.") || str.includes(":co.") || str.includes(":adsk."))
  ) {
    try {
      return `urn:${toUrlSafeBase64(str)}`;
    } catch {
      // fallthrough
    }
  }

  if (str.startsWith("urn:")) {
    str = str.substring(4);
  }

  if (!/^[A-Za-z0-9+/=_-]+$/.test(str)) {
    try {
      str = toUrlSafeBase64(str);
    } catch {
      // fallthrough
    }
  }

  return `urn:${str}`;
}

function ensureAutodeskViewerSdk(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Autodesk?.Viewing) {
      resolve();
      return;
    }

    const scriptId = "aps-viewer-script";
    const styleId = "aps-viewer-style";

    if (!document.getElementById(styleId)) {
      const style = document.createElement("link");
      style.id = styleId;
      style.rel = "stylesheet";
      style.href = "https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/style.min.css";
      document.head.appendChild(style);
    }

    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement("script");
      script.id = scriptId;
      script.src = "https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/viewer3D.min.js";
      document.head.appendChild(script);
    }

    const onLoad = () => resolve();
    const onError = () => reject(new Error("No se pudo cargar el SDK de Autodesk Forma / APS Viewer."));
    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });
  });
}

const FormaSequenceViewer: React.FC<FormaSequenceViewerProps> = ({
  urn,
  projectName,
  fileName,
  versionNumber,
  sequenceParameter = "HRM_Secuencia_Construccion",
  description,
  className,
  defaultEngine = "forma",
  headerExtraActions,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const apsHostRef = useRef<HTMLDivElement>(null);
  const threeHostRef = useRef<HTMLDivElement>(null);

  const apsViewerRef = useRef<any>(null);
  const apsModelRef = useRef<any>(null);
  const worldRef = useRef<LiveSequenceWorld | null>(null);

  // Three.js studio refs
  const threeStateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    extracted: ExtractedThreeModel;
    rafId: number | null;
    resizeObserver: ResizeObserver;
    defaultCamPos: THREE.Vector3;
    defaultTarget: THREE.Vector3;
    frames: number;
    lastFpsAt: number;
    fps: number;
    dispose: () => void;
  } | null>(null);

  // Playback state in refs (changes every animation frame)
  const pos = useRef(0);
  const dir = useRef(0);
  const speedRef = useRef(2); // index into SPEEDS -> 1x
  const fraction = useRef(0);
  const lastTime = useRef(0);
  const timer = useRef<number | null>(null);
  const off = useRef(new Set<string>());

  const [engine, setEngine] = useState<ViewerEngine>(defaultEngine);
  const engineRef = useRef<ViewerEngine>(defaultEngine);
  engineRef.current = engine;

  const [profile, setProfile] = useState<GpuProfile | null>(null);
  const [loadStage, setLoadStage] = useState<"sdk" | "model" | "sequence" | "ready">("sdk");
  const [statusMsg, setStatusMsg] = useState("Inicializando Autodesk Forma / APS Viewer…");
  const [threeBuilding, setThreeBuilding] = useState(false);
  const [threeBuildMsg, setThreeBuildMsg] = useState("");
  const [threeReady, setThreeReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const [mode, setMode] = useState("automatic");
  const [view, setView] = useState({ position: 0, total: 0, label: "", direction: 0 });
  const [speedIndex, setSpeedIndex] = useState(2);
  const [included, setIncluded] = useState(0);
  const [totalItems, setTotalItems] = useState(0);
  const [categories, setCategories] = useState<[string, number][]>([]);
  const [offList, setOffList] = useState<string[]>([]);
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1180);
  const [nav, setNav] = useState<"orbit" | "pan">("orbit");
  const [fps, setFps] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  const ready = loadStage === "ready";

  // ------------------------------------------------------------------ Apply visibility to active engine
  const applyVisibility = useCallback((stepPos: number) => {
    const world = worldRef.current;
    if (!world) return;

    const hiddenCategories = off.current;

    // 1. Update Forma / APS Viewer visibility
    const apsViewer = apsViewerRef.current;
    if (apsViewer && apsModelRef.current) {
      const toHide: number[] = [];
      const toShow: number[] = [];

      for (const item of world.items) {
        const visible = item.rank <= stepPos && !hiddenCategories.has(item.category);
        if (visible) toShow.push(item.dbId);
        else toHide.push(item.dbId);
      }

      try {
        apsViewer.setGhosting(false);
        if (toHide.length === 0) {
          apsViewer.showAll();
        } else if (toShow.length === 0) {
          apsViewer.hide(world.allDbIds);
        } else {
          // showAll + hide is faster and cleaner than isolate when ghosting is off
          apsViewer.show(toShow);
          apsViewer.hide(toHide);
        }
      } catch (e) {
        console.warn("[FormaSequenceViewer] APS visibility sync warning:", e);
      }
    }

    // 2. Update Three.js Studio visibility
    const threeState = threeStateRef.current;
    if (threeState) {
      const { dbIdToMeshes } = threeState.extracted;
      for (const item of world.items) {
        const visible = item.rank <= stepPos && !hiddenCategories.has(item.category);
        const meshes = dbIdToMeshes.get(item.dbId);
        if (!meshes) continue;
        for (let i = 0; i < meshes.length; i++) {
          meshes[i].visible = visible;
        }
      }
    }
  }, []);

  const paint = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    const total = world.steps.length;
    const step = world.steps[pos.current - 1];
    const label = !total
      ? "Sin elementos en esta secuencia"
      : step
        ? step.label + (step.structuralLabel ? " · " + step.structuralLabel : "")
        : "Inicio de la construcción";
    setView({ position: pos.current, total, label, direction: dir.current });
  }, []);

  const move = useCallback(
    (next: number) => {
      const world = worldRef.current;
      if (!world) return;
      const clamped = Math.max(0, Math.min(next, world.steps.length));
      if (clamped === pos.current) return;
      pos.current = clamped;
      applyVisibility(pos.current);
      paint();
    },
    [applyVisibility, paint]
  );

  const pause = useCallback(() => {
    if (timer.current !== null) cancelAnimationFrame(timer.current);
    timer.current = null;
    dir.current = 0;
    paint();
  }, [paint]);

  const tick = useCallback(
    (now: number) => {
      const world = worldRef.current;
      if (!world) return;
      const distancePerMs = (world.steps.length * SPEEDS[speedRef.current]) / 6000;
      const elapsed = Math.max(0, now - lastTime.current);
      fraction.current += Math.min(100, elapsed) * distancePerMs * dir.current;
      lastTime.current = Math.max(lastTime.current, now);
      const step =
        dir.current > 0
          ? Math.max(pos.current, Math.floor(fraction.current))
          : Math.min(pos.current, Math.ceil(fraction.current));
      if (step !== pos.current) move(step);
      if (
        (dir.current > 0 && pos.current === world.steps.length) ||
        (dir.current < 0 && pos.current === 0)
      ) {
        pause();
        return;
      }
      timer.current = requestAnimationFrame(tick);
    },
    [move, pause]
  );

  const play = useCallback(
    (sign: number) => {
      const world = worldRef.current;
      if (!world) return;
      if (sign === dir.current) {
        pause();
        return;
      }
      if (timer.current !== null) cancelAnimationFrame(timer.current);
      if (sign > 0 && pos.current === world.steps.length) move(0);
      if (sign < 0 && pos.current === 0) move(world.steps.length);
      dir.current = sign;
      fraction.current = pos.current;
      lastTime.current = performance.now();
      paint();
      timer.current = requestAnimationFrame(tick);
    },
    [move, pause, paint, tick]
  );

  // ------------------------------------------------------------------ Cleanup helper for Three.js
  const disposeThreeStudio = useCallback(() => {
    if (threeStateRef.current) {
      threeStateRef.current.dispose();
      threeStateRef.current = null;
    }
    setThreeReady(false);
    setThreeBuilding(false);
    setThreeBuildMsg("");
  }, []);

  // Helper to cleanly frame the model's core bounds in Forma/APS Viewer without flying away
  const frameApsCore = useCallback((viewer: any, world: LiveSequenceWorld | null, immediate: boolean) => {
    if (!viewer) return;
    try {
      viewer.resize();
      const navApi = viewer.navigation;
      // Cancel any competing Revit/LMV home transition so the camera never flies away
      navApi?.setRequestTransition?.(false);
      navApi?.setRequestHomeView?.(false);

      const LmvThree = window.Autodesk?.Viewing?.Private?.THREE;
      if (world?.coreLmvBounds && LmvThree?.Box3 && LmvThree?.Vector3) {
        const { min, max } = world.coreLmvBounds;
        const box = new LmvThree.Box3(
          new LmvThree.Vector3(min[0], min[1], min[2]),
          new LmvThree.Vector3(max[0], max[1], max[2])
        );
        navApi?.fitBounds?.(immediate, box, true, immediate);
        if (immediate) {
          viewer.autocam?.setHomeViewFrom?.(navApi.getCamera());
        }
        return;
      }
      const modelBox = viewer.model?.getBoundingBox?.();
      if (modelBox) {
        navApi?.fitBounds?.(immediate, modelBox, true, immediate);
        if (immediate) {
          viewer.autocam?.setHomeViewFrom?.(navApi.getCamera());
        }
        return;
      }
      viewer.fitToView(undefined, undefined, immediate);
    } catch (e) {
      console.warn("[FormaSequenceViewer] frameApsCore warning:", e);
    }
  }, []);

  // ------------------------------------------------------------------ 1. Load GPU profile + APS Viewer + Live Sequence
  useEffect(() => {
    if (!urn) return;
    let cancelled = false;

    pause();
    disposeThreeStudio();
    worldRef.current = null;
    apsModelRef.current = null;
    off.current.clear();
    setOffList([]);
    setCategories([]);
    setIncluded(0);
    setTotalItems(0);
    setError(null);
    setLoadStage("sdk");
    setStatusMsg("Conectando con Autodesk Forma / APS Viewer…");

    const active = probeActiveGpu();
    getMachineGpus()
      .then((machine) => !cancelled && setProfile(buildGpuProfile(active, machine)))
      .catch(() => {});

    const fetchAccessToken = async (): Promise<string> => {
      const res = await axios.get(`${API_BASE}/api/assets/token`, { withCredentials: true });
      return res.data?.access_token || "";
    };

    const boot = async () => {
      try {
        await ensureAutodeskViewerSdk();
        if (cancelled) return;

        setLoadStage("model");
        setStatusMsg(`Cargando modelo Revit "${fileName}" desde ACC…`);

        const options = {
          env: "AutodeskProduction2",
          api: "streamingV2",
          getAccessToken: async (onTokenReady: (token: string, expires: number) => void) => {
            try {
              const t = await fetchAccessToken();
              onTokenReady(t, 3600);
            } catch {
              onTokenReady("", 0);
            }
          },
        };

        await new Promise<void>((resolveInit) => {
          window.Autodesk.Viewing.Initializer(options, () => resolveInit());
        });
        if (cancelled || !apsHostRef.current) return;

        if (apsViewerRef.current) {
          try {
            apsViewerRef.current.finish();
          } catch {
            // ignore
          }
          apsViewerRef.current = null;
        }

        const viewer = new window.Autodesk.Viewing.GuiViewer3D(apsHostRef.current, {
          extensions: [],
        });
        const startedCode = viewer.start();
        if (startedCode > 0) {
          throw new Error("WebGL no está disponible en este navegador para inicializar Autodesk Viewer.");
        }
        viewer.setGhosting(false);
        viewer.setTheme("dark-theme");
        apsViewerRef.current = viewer;

        const formattedUrn = formatUrnForViewer(urn);

        await new Promise<void>((resolveDoc, rejectDoc) => {
          window.Autodesk.Viewing.Document.load(
            formattedUrn,
            (doc: any) => {
              if (cancelled) return resolveDoc();
              const root = doc.getRoot();
              const geom =
                root.getDefaultGeometry() ||
                root.search({ type: "geometry", role: "3d" })?.[0] ||
                root.search({ type: "geometry" })?.[0];
              if (!geom) {
                rejectDoc(
                  new Error("Este archivo .RVT aún no tiene una vista 3D procesada en ACC Docs.")
                );
                return;
              }

              const onGeomLoaded = () => {
                viewer.removeEventListener(
                  window.Autodesk.Viewing.GEOMETRY_LOADED_EVENT,
                  onGeomLoaded
                );
                resolveDoc();
              };
              viewer.addEventListener(
                window.Autodesk.Viewing.GEOMETRY_LOADED_EVENT,
                onGeomLoaded
              );

              viewer
                .loadDocumentNode(doc, geom)
                .then((loadedModel: any) => {
                  apsModelRef.current = loadedModel || viewer.model;
                  if (apsModelRef.current?.isLoadDone?.()) {
                    viewer.removeEventListener(
                      window.Autodesk.Viewing.GEOMETRY_LOADED_EVENT,
                      onGeomLoaded
                    );
                    resolveDoc();
                  }
                })
                .catch((err: any) => rejectDoc(err));
            },
            (errCode: any) => {
              rejectDoc(
                new Error(
                  `No se pudo abrir el modelo en ACC (código APS ${errCode}). Verifica que el archivo .RVT esté publicado y traducido en ACC Docs.`
                )
              );
            }
          );
        });

        if (cancelled) return;
        const model = apsModelRef.current || viewer.model;
        if (!model) throw new Error("El modelo no se cargó en el visor.");

        setLoadStage("sequence");
        const world = await extractLiveSequenceWorld(model, sequenceParameter, (m) => {
          if (!cancelled) setStatusMsg(m);
        });
        if (cancelled) return;

        worldRef.current = world;
        setTotalItems(world.items.length);
        setIncluded(world.included);
        setMode(world.mode);
        setCategories(
          [...world.categories]
            .map(([c, items]) => [c, items.length] as [string, number])
            .sort((a, b) => a[0].localeCompare(b[0]))
        );

        pos.current = world.steps.length;
        applyVisibility(pos.current);
        frameApsCore(viewer, world, true);
        window.setTimeout(() => {
          if (!cancelled && apsViewerRef.current === viewer) {
            frameApsCore(viewer, world, true);
          }
        }, 250);
        setLoadStage("ready");
        paint();
      } catch (err: any) {
        if (!cancelled) {
          console.error("[FormaSequenceViewer]", err);
          setError(err?.message || "No se pudo cargar el modelo Revit desde ACC.");
        }
      }
    };

    boot();

    return () => {
      cancelled = true;
      pause();
      disposeThreeStudio();
      if (apsViewerRef.current) {
        try {
          apsViewerRef.current.finish();
        } catch {
          // ignore
        }
        apsViewerRef.current = null;
      }
      apsModelRef.current = null;
    };
  }, [urn, fileName, sequenceParameter, retry, applyVisibility, disposeThreeStudio, frameApsCore, paint, pause]);

  // Keep APS Viewer resized properly
  useEffect(() => {
    if (!apsHostRef.current) return;
    const ro = new ResizeObserver(() => {
      if (apsViewerRef.current && engineRef.current === "forma") {
        try {
          apsViewerRef.current.resize();
        } catch {
          // ignore
        }
      }
    });
    ro.observe(apsHostRef.current);
    return () => ro.disconnect();
  }, []);

  // ------------------------------------------------------------------ 2. Lazily build Three.js Studio when toggled
  useEffect(() => {
    if (engine !== "threejs" || !ready || !apsModelRef.current || !threeHostRef.current) return;
    if (threeStateRef.current) {
      // Already built: just sync visibility & resize
      applyVisibility(pos.current);
      const host = threeHostRef.current;
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        threeStateRef.current.camera.aspect = host.clientWidth / host.clientHeight;
        threeStateRef.current.camera.updateProjectionMatrix();
        threeStateRef.current.renderer.setSize(host.clientWidth, host.clientHeight, false);
      }
      return;
    }

    let cancelled = false;
    setThreeBuilding(true);
    setThreeBuildMsg("Extrayendo geometría 3D del modelo Revit hacia Three.js…");

    (async () => {
      try {
        const extracted = await extractThreeModelFromAps(apsModelRef.current, (msg) => {
          if (!cancelled) setThreeBuildMsg(msg);
        });
        if (cancelled || !threeHostRef.current) {
          extracted.dispose();
          return;
        }

        const host = threeHostRef.current;
        const renderer = new THREE.WebGLRenderer({
          antialias: true,
          powerPreference: "high-performance",
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;
        renderer.domElement.style.cssText =
          "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
        host.innerHTML = "";
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color("#dbe6f2");
        scene.fog = new THREE.Fog("#dbe6f2", extracted.radius * 4, extracted.radius * 12);

        // Studio daylight
        const hemi = new THREE.HemisphereLight("#f4f8ff", "#8b8378", 0.95);
        scene.add(hemi);

        const sun = new THREE.DirectionalLight("#fff8eb", 1.85);
        const r = extracted.radius;
        sun.position.set(r * 1.4, r * 2.1, r * 1.2);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.camera.near = 0.5;
        sun.shadow.camera.far = r * 8;
        const d = r * 1.6;
        sun.shadow.camera.left = -d;
        sun.shadow.camera.right = d;
        sun.shadow.camera.top = d;
        sun.shadow.camera.bottom = -d;
        sun.shadow.bias = -0.0005;
        scene.add(sun);

        const fill = new THREE.DirectionalLight("#c9dcff", 0.45);
        fill.position.set(-r * 1.3, r * 0.8, -r * 1.1);
        scene.add(fill);

        // Ground plane + subtle grid
        const groundGeo = new THREE.CircleGeometry(r * 4.5, 48);
        groundGeo.rotateX(-Math.PI / 2);
        const groundMat = new THREE.MeshStandardMaterial({
          color: "#cfd8e3",
          roughness: 0.92,
          metalness: 0.02,
        });
        const ground = new THREE.Mesh(groundGeo, groundMat);
        ground.position.y = -0.02;
        ground.receiveShadow = true;
        scene.add(ground);

        const grid = new THREE.GridHelper(Math.ceil(r * 3), 36, "#94a3b8", "#cbd5e1");
        grid.position.y = -0.01;
        (grid.material as THREE.Material).opacity = 0.35;
        (grid.material as THREE.Material).transparent = true;
        scene.add(grid);

        scene.add(extracted.rootGroup);

        const camera = new THREE.PerspectiveCamera(
          46,
          Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight),
          Math.max(0.1, r * 0.002),
          Math.max(500, r * 20)
        );
        const defaultTarget = extracted.center.clone();
        const defaultCamPos = new THREE.Vector3(
          defaultTarget.x + r * 1.45,
          defaultTarget.y + r * 0.95,
          defaultTarget.z + r * 1.45
        );
        camera.position.copy(defaultCamPos);

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.07;
        controls.target.copy(defaultTarget);
        controls.maxPolarAngle = Math.PI * 0.495;
        controls.update();

        const resize = () => {
          const w = host.clientWidth;
          const h = host.clientHeight;
          if (w > 0 && h > 0) {
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h, false);
          }
        };
        const ro = new ResizeObserver(resize);
        ro.observe(host);
        resize();

        const stateObj = {
          renderer,
          scene,
          camera,
          controls,
          extracted,
          rafId: null as number | null,
          resizeObserver: ro,
          defaultCamPos,
          defaultTarget,
          frames: 0,
          lastFpsAt: performance.now(),
          fps: 0,
          dispose: () => {
            if (stateObj.rafId !== null) cancelAnimationFrame(stateObj.rafId);
            ro.disconnect();
            controls.dispose();
            extracted.dispose();
            groundGeo.dispose();
            groundMat.dispose();
            renderer.dispose();
            if (renderer.domElement.parentElement) {
              renderer.domElement.parentElement.removeChild(renderer.domElement);
            }
          },
        };

        const animate = (now: number) => {
          stateObj.rafId = requestAnimationFrame(animate);
          if (engineRef.current !== "threejs") return;
          controls.update();
          renderer.render(scene, camera);
          stateObj.frames++;
          if (now - stateObj.lastFpsAt >= 1000) {
            stateObj.fps = Math.round((stateObj.frames * 1000) / (now - stateObj.lastFpsAt));
            stateObj.frames = 0;
            stateObj.lastFpsAt = now;
          }
        };
        stateObj.rafId = requestAnimationFrame(animate);

        threeStateRef.current = stateObj;
        applyVisibility(pos.current);
        setThreeReady(true);
      } catch (err: any) {
        console.error("[FormaSequenceViewer Three.js]", err);
      } finally {
        if (!cancelled) setThreeBuilding(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [engine, ready, applyVisibility]);

  // Sync APS viewer resize when switching back to Forma mode
  useEffect(() => {
    if (engine === "forma" && apsViewerRef.current) {
      const id = window.setTimeout(() => {
        try {
          apsViewerRef.current?.resize();
          applyVisibility(pos.current);
        } catch {
          // ignore
        }
      }, 40);
      return () => window.clearTimeout(id);
    }
  }, [engine, applyVisibility]);

  // FPS readout in Three.js mode
  useEffect(() => {
    if (!ready) return;
    const id = window.setInterval(() => {
      setFps(engineRef.current === "threejs" ? threeStateRef.current?.fps || 0 : 0);
    }, 1000);
    return () => window.clearInterval(id);
  }, [ready]);

  // ------------------------------------------------------------------ Sequence & Navigation Controls
  const changePreset = (next: string) => {
    const world = worldRef.current;
    if (!world) return;
    pause();
    const ratio = world.steps.length ? pos.current / world.steps.length : 1;
    selectLiveSequence(world, next);
    pos.current = Math.round(ratio * world.steps.length);
    applyVisibility(pos.current);
    setMode(next);
    setIncluded(world.included);
    paint();
  };

  const toggleCategory = (category: string, on: boolean) => {
    if (on) off.current.delete(category);
    else off.current.add(category);
    setOffList([...off.current]);
    applyVisibility(pos.current);
  };

  const setAllCategories = (on: boolean) => {
    if (on) {
      off.current.clear();
    } else {
      for (const [c] of categories) off.current.add(c);
    }
    setOffList([...off.current]);
    applyVisibility(pos.current);
  };

  const changeSpeed = (delta: number) => {
    const next = Math.max(0, Math.min(SPEEDS.length - 1, speedRef.current + delta));
    speedRef.current = next;
    setSpeedIndex(next);
  };

  const chooseNav = (m: "orbit" | "pan") => {
    setNav(m);
    if (threeStateRef.current) {
      threeStateRef.current.controls.mouseButtons.LEFT =
        m === "orbit" ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    }
    if (apsViewerRef.current) {
      try {
        apsViewerRef.current.setActiveNavigationTool(m === "orbit" ? "orbit" : "pan");
      } catch {
        // ignore
      }
    }
  };

  const resetView = () => {
    if (engine === "threejs" && threeStateRef.current) {
      const { camera, controls, defaultCamPos, defaultTarget } = threeStateRef.current;
      camera.position.copy(defaultCamPos);
      controls.target.copy(defaultTarget);
      controls.update();
    } else if (apsViewerRef.current) {
      frameApsCore(apsViewerRef.current, worldRef.current, false);
    }
  };

  const toggleFullscreen = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.().then(() => el.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frameRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const visibleCount = useMemo(() => {
    const world = worldRef.current;
    if (!world) return included;
    let hidden = 0;
    for (const c of offList) {
      for (const item of world.categories.get(c) || []) {
        if (Number.isFinite(item.rank)) hidden++;
      }
    }
    return Math.max(0, included - hidden);
  }, [included, offList, mode]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === "SELECT" || (e.target as HTMLElement)?.tagName === "INPUT")
      return;
    if (!ready) return;
    if (e.code === "Space") {
      e.preventDefault();
      play(1);
    } else if (e.code === "ArrowRight") {
      e.preventDefault();
      pause();
      move(pos.current + 1);
    } else if (e.code === "ArrowLeft") {
      e.preventDefault();
      pause();
      move(pos.current - 1);
    } else if (e.code === "Home") {
      pause();
      move(0);
    } else if (e.code === "End") {
      pause();
      move(worldRef.current?.steps.length || 0);
    }
  };

  const activeGpuName = profile?.active?.name || "";
  const preset = LIVE_SEQUENCE_PRESETS.find((p) => p.value === mode);
  const maxCount = categories.reduce((m, [, n]) => Math.max(m, n), 1);
  const donePct = view.total ? Math.round((100 * view.position) / view.total) : 0;
  const phase =
    view.direction > 0
      ? "Construyendo"
      : view.direction < 0
        ? "Desmontando"
        : !view.total
          ? "Sin pasos"
          : view.position === 0
            ? "Terreno"
            : view.position === view.total
              ? "Obra completa"
              : "En pausa";

  const loaderSteps: LoadStep[] = [
    {
      label: "SDK Autodesk Forma / APS",
      state: loadStage === "sdk" ? "active" : "done",
      detail: loadStage === "sdk" ? "conectando…" : "listo",
    },
    {
      label: "Modelo Revit (.RVT) desde ACC",
      state: loadStage === "model" ? "active" : loadStage === "sdk" ? "wait" : "done",
      detail: loadStage === "model" ? fileName : loadStage === "sdk" ? undefined : "geometría cargada",
    },
    {
      label: "Secuencia Constructiva 4D",
      state: loadStage === "sequence" ? "active" : loadStage === "ready" ? "done" : "wait",
      detail: loadStage === "sequence" ? statusMsg : undefined,
    },
  ];

  const transportButton = (
    label: string,
    onClick: () => void,
    icon: React.ReactNode,
    opts: { on?: boolean; big?: boolean; disabled?: boolean } = {}
  ) => (
    <button
      type="button"
      onClick={onClick}
      disabled={opts.disabled}
      aria-pressed={opts.on}
      aria-label={label}
      title={label}
      className={cn(
        "grid shrink-0 place-items-center rounded-full transition-[background-color,transform] duration-200 active:scale-[0.94] cursor-pointer",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F1B2A] disabled:opacity-40",
        opts.big ? "h-11 w-11" : "h-8 w-8",
        opts.big || opts.on
          ? "bg-[#E65A28] text-white hover:bg-[#F06B3B]"
          : "text-white/80 hover:bg-white/10 hover:text-white"
      )}
    >
      {icon}
    </button>
  );

  return (
    <section
      className={cn("flex min-h-0 flex-1 flex-col gap-2", className)}
      aria-label={`Forma Sequence: ${projectName}`}
    >
      <GpuPreferenceBanner profile={profile} />

      {/* Single slim 44px viewer toolbar — maximizes 3D viewport area */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 shadow-2xs shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate text-xs font-extrabold text-[#173B59]" title={`${projectName} · ${fileName}`}>
            {fileName}
          </span>
          {versionNumber && (
            <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 border border-emerald-200">
              v{versionNumber}
            </span>
          )}
          {totalItems > 0 && (
            <span className="hidden xl:inline text-[11px] font-medium text-slate-500 tabular-nums shrink-0">
              · {digit.format(visibleCount)}/{digit.format(totalItems)} elem.
            </span>
          )}
          {engine === "threejs" && fps > 0 && (
            <span className="hidden xl:inline text-[11px] font-mono font-semibold text-slate-500 tabular-nums shrink-0">
              · {fps} fps
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {/* Dual Viewer Mode Toggle */}
          <div
            role="radiogroup"
            aria-label="Motor de visualización"
            className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={engine === "forma"}
              onClick={() => setEngine("forma")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer",
                engine === "forma"
                  ? "bg-[#173B59] text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              )}
            >
              <Boxes className="h-3.5 w-3.5" />
              Forma Viewer (APS)
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={engine === "threejs"}
              onClick={() => setEngine("threejs")}
              disabled={!ready}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold transition-all cursor-pointer disabled:opacity-45",
                engine === "threejs"
                  ? "bg-[#E65A28] text-white shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              )}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Three.js Studio
            </button>
          </div>

          {headerExtraActions}

          <button
            type="button"
            onClick={toggleFullscreen}
            title="Pantalla completa (Esc para salir)"
            className="inline-flex items-center gap-1 rounded-lg bg-[#173B59] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#12304a] transition cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Pantalla completa</span>
          </button>
        </div>
      </div>

      <div
        ref={frameRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className={STAGE_CLASS(fullscreen)}
        aria-label="Vista 3D de la secuencia constructiva"
      >
        {/* Forma / APS Viewer Host (kept mounted so switching engines is instant) */}
        <div
          ref={apsHostRef}
          className={cn(
            "absolute inset-0",
            engine === "forma" ? "z-0 opacity-100" : "pointer-events-none invisible -z-10"
          )}
        />

        {/* Three.js Studio Host */}
        <div
          ref={threeHostRef}
          className={cn(
            "absolute inset-0",
            engine === "threejs" ? "z-0 opacity-100" : "pointer-events-none invisible -z-10"
          )}
        />

        {/* Three.js extraction overlay */}
        {engine === "threejs" && threeBuilding && (
          <div className="absolute inset-0 z-20 grid place-items-center bg-[#0F1B2A]/85 backdrop-blur-sm">
            <div className="flex flex-col items-center gap-3 text-center px-6">
              <Loader2 className="h-7 w-7 animate-spin text-[#E65A28]" />
              <p className="text-sm font-bold text-white">Construyendo escena Three.js Studio</p>
              <p className="text-xs text-white/65">{threeBuildMsg}</p>
            </div>
          </div>
        )}

        {/* Top-left HUD: Engine indicator + Navigation tools */}
        {ready && (
          <div className="absolute left-3 top-3 z-10 flex flex-col items-start gap-2">
            <div className={cn(HUD_PANEL, "flex items-center gap-1 rounded-xl p-1")}>
              <div role="radiogroup" aria-label="Arrastre del ratón" className="flex rounded-lg bg-white/[0.04]">
                {(["orbit", "pan"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={m === nav}
                    onClick={() => chooseNav(m)}
                    title={m === "orbit" ? "Arrastrar para orbitar" : "Arrastrar para desplazar"}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-semibold transition-colors duration-200 cursor-pointer",
                      m === nav ? "bg-white text-[#173B59]" : "text-white/70 hover:text-white"
                    )}
                  >
                    {m === "orbit" ? <Rotate3d className="h-3.5 w-3.5" /> : <Hand className="h-3.5 w-3.5" />}
                    {m === "orbit" ? "Orbitar" : "Desplazar"}
                  </button>
                ))}
              </div>
              <span className="mx-0.5 h-5 w-px bg-white/10" aria-hidden="true" />
              <button
                type="button"
                onClick={resetView}
                className={HUD_ICON_BUTTON}
                title="Vista inicial"
                aria-label="Vista inicial"
              >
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
              <span className="mx-0.5 h-5 w-px bg-white/10" aria-hidden="true" />
              <button
                type="button"
                onClick={() => setEngine(engine === "forma" ? "threejs" : "forma")}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#E65A28]/20 px-2.5 text-[11px] font-bold text-orange-200 hover:bg-[#E65A28] hover:text-white transition-colors cursor-pointer"
                title="Cambiar entre Forma Viewer (APS) y Three.js Studio"
              >
                <Box className="h-3.5 w-3.5" />
                {engine === "forma" ? "Forma (APS)" : "Three.js"}
              </button>
            </div>
          </div>
        )}

        {/* Right HUD: 6 Sequence Presets + Revit Categories */}
        {ready && (
          <aside
            className={cn(
              HUD_PANEL,
              "absolute right-3 top-3 z-10 flex max-h-[calc(100%-11.5rem)] flex-col overflow-hidden transition-[width] duration-300",
              panelOpen ? "w-[288px]" : "w-auto"
            )}
            aria-label="Orden y categorías"
          >
            <div className={cn("flex items-center gap-2", panelOpen ? "px-4 pb-2 pt-3" : "p-1")}>
              {panelOpen && <p className="flex-1 text-sm font-bold">Orden de la secuencia</p>}
              <button
                type="button"
                onClick={() => setPanelOpen((o) => !o)}
                className={cn(
                  HUD_ICON_BUTTON,
                  !panelOpen && "flex w-auto items-center gap-2 px-2.5 text-[12px] font-semibold"
                )}
                aria-expanded={panelOpen}
                title={panelOpen ? "Ocultar el panel" : "Orden y categorías"}
              >
                {panelOpen ? (
                  <PanelRightClose className="h-4 w-4" />
                ) : (
                  <>
                    <ListOrdered className="h-4 w-4" /> {preset?.label}
                  </>
                )}
              </button>
            </div>
            {panelOpen && (
              <div className="min-h-0 overflow-y-auto px-2 pb-3 [scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.2)_transparent]">
                <div role="radiogroup" aria-label="Orden de la secuencia" className="space-y-0.5">
                  {LIVE_SEQUENCE_PRESETS.map((p) => {
                    const on = p.value === mode;
                    return (
                      <button
                        key={p.value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        onClick={() => !on && changePreset(p.value)}
                        className={cn(
                          "w-full rounded-xl px-2.5 py-2 text-left transition-colors duration-200 cursor-pointer",
                          on ? "bg-white/[0.08]" : "hover:bg-white/[0.05]"
                        )}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            className={cn(
                              "grid h-4 w-4 shrink-0 place-items-center rounded-full border",
                              on ? "border-[#E65A28] bg-[#E65A28]" : "border-white/25"
                            )}
                          >
                            {on && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </span>
                          <span className={cn("text-[13px] font-semibold", on ? "text-white" : "text-white/75")}>
                            {p.label}
                          </span>
                        </span>
                        {on && (
                          <span className="mt-1 block pl-[26px] text-[12px] leading-snug text-white/55">
                            {p.title}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="mx-2.5 mt-3 border-t border-white/10 pt-3">
                  <div className="flex items-baseline justify-between">
                    <p className="text-sm font-bold">Categorías Revit</p>
                    <span className="text-[12px] tabular-nums text-white/50">
                      {categories.length - offList.length} de {categories.length}
                    </span>
                  </div>
                  <div className="mt-1 flex gap-3 text-[12px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setAllCategories(true)}
                      disabled={!offList.length}
                      className="text-[#F28A5E] hover:text-white disabled:text-white/30 cursor-pointer"
                    >
                      Mostrar todas
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllCategories(false)}
                      disabled={offList.length === categories.length}
                      className="text-white/55 hover:text-white disabled:text-white/25 cursor-pointer"
                    >
                      Ocultar todas
                    </button>
                  </div>
                </div>

                <ul className="mt-2 space-y-px">
                  {categories.map(([c, n]) => {
                    const on = !offList.includes(c);
                    return (
                      <li key={c}>
                        <label className="group relative flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-white/[0.05]">
                          <input
                            type="checkbox"
                            className="peer sr-only"
                            checked={on}
                            onChange={(e) => toggleCategory(c, e.target.checked)}
                          />
                          <span
                            aria-hidden="true"
                            className={cn(
                              "grid h-4 w-4 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150",
                              on ? "border-[#E65A28] bg-[#E65A28]" : "border-white/25 bg-transparent"
                            )}
                          >
                            {on && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block truncate text-[12px] font-medium",
                                on ? "text-white/90" : "text-white/40"
                              )}
                              title={c}
                            >
                              {c}
                            </span>
                            <span className="mt-1 block h-[2px] rounded-full bg-white/[0.06]">
                              <span
                                className={cn("block h-full rounded-full", on ? "bg-white/35" : "bg-white/10")}
                                style={{ width: `${Math.max(2, (100 * n) / maxCount)}%` }}
                              />
                            </span>
                          </span>
                          <span
                            className={cn(
                              "w-12 text-right text-[12px] tabular-nums",
                              on ? "text-white/60" : "text-white/30"
                            )}
                          >
                            {digit.format(n)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </aside>
        )}

        {/* Bottom HUD: Controls help + 4D Sequence Transport Bar */}
        {ready && (
          <div className="absolute inset-x-3 bottom-3 z-10 flex items-end gap-3 pointer-events-none">
            <div className="pointer-events-auto">
              <ControlsPopover
                className="hidden shrink-0 md:block"
                groups={[
                  { keys: ["Espacio"], label: "Reproducir / pausa" },
                  { keys: ["←", "→"], label: "Paso anterior / siguiente" },
                  { keys: ["Inicio", "Fin"], label: "Terreno / obra completa" },
                  { keys: ["Arrastrar"], label: nav === "orbit" ? "Orbitar" : "Desplazar" },
                  { keys: ["Rueda"], label: "Acercar / alejar" },
                ]}
              />
            </div>

            <div className={cn(HUD_PANEL, "pointer-events-auto mx-auto w-full max-w-[940px] px-4 pb-3 pt-3")}>
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-[12px] font-semibold text-white/55">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        view.direction
                          ? "bg-[#E65A28] animate-pulse"
                          : view.position === view.total
                            ? "bg-emerald-400"
                            : "bg-white/40"
                      )}
                      aria-hidden="true"
                    />
                    {phase}
                  </p>
                  <p className="mt-0.5 truncate text-[15px] font-semibold leading-snug text-white" title={view.label}>
                    {view.label}
                  </p>
                </div>
                <p className="shrink-0 text-right tabular-nums">
                  <span className="text-[22px] font-extrabold leading-none tracking-[-0.02em]">
                    {digit.format(view.position)}
                  </span>
                  <span className="text-[13px] font-semibold text-white/45"> / {digit.format(view.total)}</span>
                  <span className="ml-2 rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[11px] font-semibold text-white/70">
                    {donePct} %
                  </span>
                </p>
              </div>

              <div className="mt-2.5 flex items-center gap-1.5">
                {transportButton("Paso anterior (←)", () => (pause(), move(pos.current - 1)), <SkipBack className="h-4 w-4" />, {
                  disabled: !view.total || view.position === 0,
                })}
                {transportButton(
                  view.direction < 0 ? "Pausa" : "Reproducir hacia atrás",
                  () => play(-1),
                  view.direction < 0 ? <Pause className="h-4 w-4" /> : <Rewind className="h-4 w-4" />,
                  { on: view.direction < 0, disabled: !view.total }
                )}
                {transportButton(
                  view.direction > 0 ? "Pausa (Espacio)" : "Reproducir (Espacio)",
                  () => play(1),
                  view.direction > 0 ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 translate-x-px" />,
                  { big: true, on: view.direction > 0, disabled: !view.total }
                )}
                {transportButton("Paso siguiente (→)", () => (pause(), move(pos.current + 1)), <SkipForward className="h-4 w-4" />, {
                  disabled: !view.total || view.position === view.total,
                })}

                <div className="group relative mx-2 h-8 min-w-0 flex-1">
                  <input
                    type="range"
                    min={0}
                    max={view.total}
                    value={view.position}
                    disabled={!view.total}
                    onChange={(e) => {
                      pause();
                      move(Number(e.target.value));
                    }}
                    aria-label="Línea de tiempo de la secuencia"
                    className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                  />
                  <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/[0.12] transition-[height] duration-200 group-hover:h-1.5">
                    <div className="h-full rounded-full bg-[#E65A28]" style={{ width: `${donePct}%` }} />
                  </div>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-[#E65A28] shadow-[0_2px_8px_rgba(4,10,18,0.6)] transition-transform duration-200 group-hover:scale-110"
                    style={{ left: `${donePct}%` }}
                  />
                </div>

                <div className="flex shrink-0 items-center rounded-full bg-white/[0.07] p-0.5" title="Velocidad (6 s a 1×)">
                  <button
                    type="button"
                    onClick={() => changeSpeed(-1)}
                    disabled={speedIndex === 0}
                    aria-label="Menos velocidad"
                    className="grid h-7 w-7 place-items-center rounded-full text-white/75 hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <output className="w-11 text-center text-[12px] font-bold tabular-nums" aria-live="polite">
                    {SPEEDS[speedIndex]}×
                  </output>
                  <button
                    type="button"
                    onClick={() => changeSpeed(1)}
                    disabled={speedIndex === SPEEDS.length - 1}
                    aria-label="Más velocidad"
                    className="grid h-7 w-7 place-items-center rounded-full text-white/75 hover:bg-white/10 hover:text-white disabled:opacity-30 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Loading / Error overlay */}
        {(!ready || error) && (
          <StageLoader
            kind="Forma Sequence · ACC → 4D"
            title={projectName}
            subtitle={fileName}
            steps={loaderSteps}
            error={
              error && (
                <>
                  <p className="flex gap-2">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-300" />
                    {error}
                  </p>
                  <button
                    type="button"
                    onClick={() => setRetry((r) => r + 1)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[13px] font-semibold text-[#173B59] hover:bg-slate-100 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Volver a intentar
                  </button>
                </>
              )
            }
            note="Conectado en vivo con Autodesk Construction Cloud: siempre carga la versión más reciente del archivo .RVT sin necesidad de exportar ni subir modelos adicionales."
          />
        )}
      </div>
    </section>
  );
};

export default FormaSequenceViewer;
