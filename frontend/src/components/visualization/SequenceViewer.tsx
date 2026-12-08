import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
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
  RotateCcw,
  Rotate3d,
  SkipBack,
  SkipForward,
  Sun,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getMachineGpus, VizApiError } from "@/lib/visualization/api";
import { buildGpuProfile, probeActiveGpu, type GpuProfile } from "@/lib/visualization/gpuProfile";
import { loadSequence, selectSequence, SEQUENCE_PRESETS, type LoadProgress, type SequenceItem, type SequenceWorld } from "@/lib/visualization/sequence/sequenceData";
import { createSequenceStudio, type StudioApi } from "@/lib/visualization/sequence/sequenceStudio";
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

/*
 * Construction-sequence viewer for a baked dataset in ACC Visualization/<dataset> (see lib/visualization/sequence).
 * Playback is the DevCon viewer's: the whole sequence plays in 6 s at 1x, forward or backward, with a timeline,
 * six presets and a category filter. Rendering runs on the GPU the browser uses; the banner asks for the dedicated card.
 */

export type SequenceViewerHandle = { toggleFullscreen: () => void };

type Props = { dataset: string; name: string; description?: string; className?: string };

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
const digit = new Intl.NumberFormat("es-MX");

function errorText(err: any): string {
  const status = err?.status ?? (err instanceof VizApiError ? err.status : undefined);
  if (status === 401) return "Tu sesión del Hub expiró. Vuelve a iniciar sesión para ver el modelo.";
  if (status === 404) return err?.message || "No se encontró la secuencia en la carpeta de visualización de ACC.";
  if (err?.name === "TypeError") return "No se pudo conectar con el servidor del Hub (localhost:3001).";
  return err?.message || "No se pudo cargar la secuencia.";
}

const SequenceViewer = forwardRef<SequenceViewerHandle, Props>(({ dataset, name, description, className }, ref) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const studioRef = useRef<StudioApi | null>(null);
  const worldRef = useRef<SequenceWorld | null>(null);
  // playback state lives in refs: it changes every frame
  const pos = useRef(0);
  const dir = useRef(0);
  const speedRef = useRef(2);
  const fraction = useRef(0);
  const lastTime = useRef(0);
  const timer = useRef<number | null>(null);
  const off = useRef(new Set<string>());

  const [profile, setProfile] = useState<GpuProfile | null>(null);
  const [progress, setProgress] = useState<LoadProgress | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const [title, setTitle] = useState("Secuencia constructiva");
  const [subtitle, setSubtitle] = useState("");
  const [triangles, setTriangles] = useState(0);
  const [mode, setMode] = useState("automatic");
  const [view, setView] = useState({ position: 0, total: 0, label: "", direction: 0 });
  const [speedIndex, setSpeedIndex] = useState(2);
  const [included, setIncluded] = useState(0);
  const [categories, setCategories] = useState<[string, number][]>([]);
  const [offList, setOffList] = useState<string[]>([]);
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1180);
  const [nav, setNav] = useState<"orbit" | "pan">("orbit");
  const [fps, setFps] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  const enabled = useCallback((item: SequenceItem) => Number.isFinite(item.rank) && !off.current.has(item.category), []);

  const paint = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    const total = world.steps.length;
    const step = world.steps[pos.current - 1];
    const label = !total
      ? "Sin elementos en esta secuencia"
      : step
      ? step.label.replace(/ above model base$/, " sobre la base del modelo") + (step.structuralLabel ? " · " + step.structuralLabel : "")
      : "Inicio de la construcción";
    setView({ position: pos.current, total, label, direction: dir.current });
  }, []);

  const move = useCallback(
    (next: number, animate = false) => {
      const world = worldRef.current;
      const studio = studioRef.current;
      if (!world || !studio) return;
      const previous = pos.current;
      pos.current = Math.max(0, Math.min(next, world.steps.length));
      if (pos.current === previous) return;
      studio.move(previous, pos.current, animate);
      paint();
    },
    [paint]
  );

  const pause = useCallback(() => {
    if (timer.current !== null) cancelAnimationFrame(timer.current);
    timer.current = null;
    dir.current = 0;
    studioRef.current?.settle();
    paint();
  }, [paint]);

  const tick = useCallback(
    (now: number) => {
      const world = worldRef.current;
      if (!world) return;
      const distancePerMs = (world.steps.length * SPEEDS[speedRef.current]) / 6000;
      // The first refresh timestamp can precede the click; a negative interval would replay the previous step.
      const elapsed = Math.max(0, now - lastTime.current);
      fraction.current += Math.min(100, elapsed) * distancePerMs * dir.current;
      lastTime.current = Math.max(lastTime.current, now);
      const step = dir.current > 0 ? Math.max(pos.current, Math.floor(fraction.current)) : Math.min(pos.current, Math.ceil(fraction.current));
      if (step !== pos.current) move(step, true);
      if ((dir.current > 0 && pos.current === world.steps.length) || (dir.current < 0 && pos.current === 0)) {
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
      if (!world || !studioRef.current) return;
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
      studioRef.current.beginPlayback();
      paint();
      timer.current = requestAnimationFrame(tick);
    },
    [move, pause, paint, tick]
  );

  // ------------------------------------------------------------------ load: GPU, files from ACC, studio
  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    setReady(false);
    setError(null);
    setProgress(null);
    setStatus("");
    (async () => {
      try {
        const active = probeActiveGpu();
        getMachineGpus().then((machine) => !cancelled && setProfile(buildGpuProfile(active, machine)));
        const data = await loadSequence(dataset, (p) => !cancelled && setProgress({ ...p }), abort.signal);
        if (cancelled) return;
        worldRef.current = data.world;
        setTitle(data.manifest.title);
        setTriangles(data.manifest.counts.triangles);
        setSubtitle(
          data.manifest.sources
            .map((s) => `${s.label}${s.version ? " V" + s.version : ""}`)
            .join(" + ")
        );
        setCategories([...data.world.categories].map(([c, items]) => [c, items.length] as [string, number]).sort((a, b) => a[0].localeCompare(b[0])));
        const studio = await createSequenceStudio(hostRef.current!, data, (m) => !cancelled && setStatus(m));
        if (cancelled) {
          studio.dispose();
          return;
        }
        studioRef.current = studio;
        pos.current = data.world.steps.length;
        studio.resetSequence(pos.current, enabled);
        studio.setNavigation("orbit");
        studio.resume();
        setIncluded(data.world.included);
        setMode(data.world.mode);
        setStatus(studio.lightingStatus);
        setReady(true);
        paint();
      } catch (err) {
        if (!cancelled && (err as Error)?.name !== "AbortError") {
          console.error("[Secuencia]", err);
          setError(errorText(err));
        }
      }
    })();
    return () => {
      cancelled = true;
      abort.abort();
      if (timer.current !== null) cancelAnimationFrame(timer.current);
      timer.current = null;
      dir.current = 0;
      studioRef.current?.dispose();
      studioRef.current = null;
      worldRef.current = null;
    };
  }, [dataset, retry, enabled, paint]);

  // frame-rate readout (measured only while the image is moving)
  useEffect(() => {
    if (!ready) return;
    const id = window.setInterval(() => setFps(studioRef.current?.fps || 0), 1000);
    return () => window.clearInterval(id);
  }, [ready]);

  // ------------------------------------------------------------------ controls
  const changePreset = (next: string) => {
    const world = worldRef.current;
    const studio = studioRef.current;
    if (!world || !studio) return;
    pause();
    const ratio = world.steps.length ? pos.current / world.steps.length : 1;
    selectSequence(world, next);
    pos.current = Math.round(ratio * world.steps.length);
    studio.resetSequence(pos.current, enabled);
    setMode(next);
    setIncluded(world.included);
    paint();
  };

  const toggleCategory = (category: string, on: boolean) => {
    const world = worldRef.current;
    if (!world || !studioRef.current) return;
    if (on) off.current.delete(category);
    else off.current.add(category);
    setOffList([...off.current]);
    studioRef.current.setVisible(world.categories.get(category) || [], enabled);
  };

  const setAllCategories = (on: boolean) => {
    const world = worldRef.current;
    if (!world || !studioRef.current) return;
    const changed = categories.map(([c]) => c).filter((c) => off.current.has(c) === on);
    for (const c of changed) on ? off.current.delete(c) : off.current.add(c);
    setOffList([...off.current]);
    studioRef.current.setVisible(changed.flatMap((c) => world.categories.get(c) || []), enabled);
  };

  const changeSpeed = (delta: number) => {
    const next = Math.max(0, Math.min(SPEEDS.length - 1, speedRef.current + delta));
    speedRef.current = next;
    setSpeedIndex(next);
  };

  const chooseNav = (m: "orbit" | "pan") => {
    setNav(m);
    studioRef.current?.setNavigation(m);
  };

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

  const visibleCount = useMemo(() => {
    const world = worldRef.current;
    if (!world) return included;
    let hidden = 0;
    for (const c of offList) for (const item of world.categories.get(c) || []) if (Number.isFinite(item.rank)) hidden++;
    return included - hidden;
  }, [included, offList, mode]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === "SELECT" || (e.target as HTMLElement)?.tagName === "INPUT") return;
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

  const pct = progress?.total ? Math.min(100, Math.round((100 * progress.got) / progress.total)) : 0;
  const activeGpuName = profile?.active?.name || "";
  const heavyForThisPc = profile && profile.recommended === "ligera";
  const preset = SEQUENCE_PRESETS.find((p) => p.value === mode);
  const totalItems = worldRef.current?.items.length || 0;
  // elements in the current order minus the hidden categories
  const maxCount = categories.reduce((m, [, n]) => Math.max(m, n), 1);
  const refining = /Refinando/.test(status);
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
  const downloading = !progress || progress.stage === "manifest" || progress.stage === "download";
  const loaderSteps: LoadStep[] = [
    { label: "Tarjeta gráfica", state: profile ? "done" : "active", detail: activeGpuName || "detectando" },
    {
      label: "Modelo federado desde ACC",
      state: downloading ? "active" : "done",
      tag: progress?.fromCache && progress.got > 0 ? "copia local" : undefined,
      detail: progress?.total ? `${mb(progress.got)} / ${mb(progress.total)} MB` : "leyendo la carpeta",
      pct: progress?.total ? pct : undefined,
    },
    {
      label: "Escena e iluminación",
      state: downloading ? "wait" : "active",
      detail: downloading ? undefined : status || "preparando la escena",
    },
  ];

  const transportButton = (label: string, onClick: () => void, icon: React.ReactNode, opts: { on?: boolean; big?: boolean; disabled?: boolean } = {}) => (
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
        opts.big || opts.on ? "bg-[#E65A28] text-white hover:bg-[#F06B3B]" : "text-white/80 hover:bg-white/10 hover:text-white"
      )}
    >
      {icon}
    </button>
  );

  const readouts: Readout[] = [
    { label: "Modelos en ACC", value: subtitle || "…", title: subtitle },
    { label: "Orden", value: preset?.label || "…" },
    {
      label: "Elementos visibles",
      value: totalItems ? `${digit.format(visibleCount)} de ${digit.format(totalItems)}` : "…",
      title: offList.length ? `${offList.length} categorías ocultas` : "Todas las categorías visibles",
    },
    { label: "Rendimiento", value: fps ? `${fps} fps` : ready ? "en reposo" : "…", testId: "sequence-stats", tone: fps && fps < 24 ? "warn" : "default" },
    { label: "Tarjeta gráfica", value: activeGpuName ? shortGpu(activeGpuName) : "detectando", title: studioRef.current?.rendererLabel || activeGpuName },
  ];

  return (
    <ViewerSheet
      kind="Secuencia constructiva"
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
      <div ref={frameRef} tabIndex={0} onKeyDown={onKeyDown} className={STAGE_CLASS(fullscreen)} aria-label="Vista 3D de la secuencia">
        <div ref={hostRef} className="absolute inset-0" />

        {/* top-left: navigation tools + lighting state */}
        {ready && (
          <div className="absolute left-3 top-3 flex flex-col items-start gap-2">
            <div className={cn(HUD_PANEL, "flex items-center gap-1 rounded-xl p-1")}>
              <div role="radiogroup" aria-label="Arrastre del ratón" className="flex rounded-lg bg-white/[0.04]">
                {(["orbit", "pan"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={m === nav}
                    onClick={() => chooseNav(m)}
                    title={m === "orbit" ? "Arrastrar para orbitar alrededor del modelo" : "Arrastrar para desplazar la vista"}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-semibold transition-colors duration-200 cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70",
                      m === nav ? "bg-white text-[#173B59]" : "text-white/70 hover:text-white"
                    )}
                  >
                    {m === "orbit" ? <Rotate3d className="h-3.5 w-3.5" /> : <Hand className="h-3.5 w-3.5" />}
                    {m === "orbit" ? "Orbitar" : "Desplazar"}
                  </button>
                ))}
              </div>
              <span className="mx-0.5 h-5 w-px bg-white/10" aria-hidden="true" />
              <button type="button" onClick={() => studioRef.current?.resetView()} className={HUD_ICON_BUTTON} title="Vista inicial" aria-label="Vista inicial">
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
            {status && (
              <div className={cn(HUD_PANEL, "inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[12px] font-medium text-white/80 viz-pop")}>
                {refining ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E65A28]" /> : <Sun className="h-3.5 w-3.5 text-amber-300" />}
                {status}
              </div>
            )}
            {fullscreen && (
              <div className={cn(HUD_PANEL, "max-w-sm px-4 py-3")}>
                <p className="text-[12px] font-semibold text-[#E65A28]">Secuencia constructiva</p>
                <p className="text-lg font-extrabold leading-tight">{name}</p>
                {subtitle && <p className="mt-0.5 text-[12px] text-white/55">{subtitle}</p>}
              </div>
            )}
          </div>
        )}

        {/* right: order of the sequence + categories */}
        {ready && (
          <aside
            className={cn(
              HUD_PANEL,
              "absolute right-3 top-3 flex max-h-[calc(100%-11rem)] flex-col overflow-hidden transition-[width] duration-300",
              panelOpen ? "w-[288px]" : "w-auto"
            )}
            aria-label="Orden y categorías"
          >
            <div className={cn("flex items-center gap-2", panelOpen ? "px-4 pb-2 pt-3" : "p-1")}>
              {panelOpen && <p className="flex-1 text-sm font-bold">Orden de la secuencia</p>}
              <button
                type="button"
                onClick={() => setPanelOpen((o) => !o)}
                className={cn(HUD_ICON_BUTTON, !panelOpen && "flex w-auto items-center gap-2 px-2.5 text-[12px] font-semibold")}
                aria-expanded={panelOpen}
                title={panelOpen ? "Ocultar el panel" : "Orden y categorías"}
              >
                {panelOpen ? <PanelRightClose className="h-4 w-4" /> : (
                  <>
                    <ListOrdered className="h-4 w-4" /> {preset?.label}
                  </>
                )}
              </button>
            </div>
            {panelOpen && (
              <div className="min-h-0 overflow-y-auto px-2 pb-3 [scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.2)_transparent]">
                <div role="radiogroup" aria-label="Orden de la secuencia" className="space-y-0.5">
                  {SEQUENCE_PRESETS.map((p) => {
                    const on = p.value === mode;
                    return (
                      <button
                        key={p.value}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        data-value={p.value}
                        onClick={() => !on && changePreset(p.value)}
                        className={cn(
                          "w-full rounded-xl px-2.5 py-2 text-left transition-colors duration-200 cursor-pointer",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70",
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
                          <span className={cn("text-[13px] font-semibold", on ? "text-white" : "text-white/75")}>{p.label}</span>
                        </span>
                        {on && <span className="mt-1 block pl-[26px] text-[12px] leading-snug text-white/55">{p.title}</span>}
                      </button>
                    );
                  })}
                </div>

                <div className="mx-2.5 mt-3 border-t border-white/10 pt-3">
                  <div className="flex items-baseline justify-between">
                    <p className="text-sm font-bold">Categorías</p>
                    <span className="text-[12px] tabular-nums text-white/50">
                      {categories.length - offList.length} de {categories.length}
                    </span>
                  </div>
                  <div className="mt-1 flex gap-3 text-[12px] font-semibold">
                    <button type="button" onClick={() => setAllCategories(true)} disabled={!offList.length} className="text-[#F28A5E] hover:text-white disabled:text-white/30 cursor-pointer">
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
                          <input type="checkbox" className="peer sr-only" checked={on} onChange={(e) => toggleCategory(c, e.target.checked)} />
                          <span
                            aria-hidden="true"
                            className={cn(
                              "grid h-4 w-4 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150",
                              "peer-focus-visible:ring-2 peer-focus-visible:ring-[#E65A28]/70",
                              on ? "border-[#E65A28] bg-[#E65A28]" : "border-white/25 bg-transparent"
                            )}
                          >
                            {on && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={cn("block truncate text-[12px] font-medium", on ? "text-white/90" : "text-white/40")} title={c}>
                              {c}
                            </span>
                            <span className="mt-1 block h-[2px] rounded-full bg-white/[0.06]">
                              <span
                                className={cn("block h-full rounded-full", on ? "bg-white/35" : "bg-white/10")}
                                style={{ width: `${Math.max(2, (100 * n) / maxCount)}%` }}
                              />
                            </span>
                          </span>
                          <span className={cn("w-12 text-right text-[12px] tabular-nums", on ? "text-white/60" : "text-white/30")}>{digit.format(n)}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </aside>
        )}

        {/* bottom: controls help + the build transport */}
        {ready && (
          <div className="absolute inset-x-3 bottom-3 flex items-end gap-3">
            <ControlsPopover
              className="hidden shrink-0 md:block"
              groups={[
                { keys: ["Espacio"], label: "Reproducir / pausa" },
                { keys: ["←", "→"], label: "Paso anterior / siguiente" },
                { keys: ["Inicio", "Fin"], label: "Terreno / obra completa" },
                { keys: ["Arrastrar"], label: nav === "orbit" ? "Orbitar" : "Desplazar" },
                { keys: ["Clic der."], label: "Desplazar" },
                { keys: ["Rueda"], label: "Acercar / alejar" },
              ]}
            />
            <div className={cn(HUD_PANEL, "mx-auto w-full max-w-[940px] px-4 pb-3 pt-3")}>
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-[12px] font-semibold text-white/55">
                    <span
                      className={cn("h-1.5 w-1.5 rounded-full", view.direction ? "bg-[#E65A28] animate-pulse" : view.position === view.total ? "bg-emerald-400" : "bg-white/40")}
                      aria-hidden="true"
                    />
                    {phase}
                  </p>
                  <p className="mt-0.5 truncate text-[15px] font-semibold leading-snug text-white" data-testid="sequence-step" title={view.label}>
                    {view.label}
                  </p>
                </div>
                <p className="shrink-0 text-right tabular-nums">
                  <span className="text-[22px] font-extrabold leading-none tracking-[-0.02em]">{digit.format(view.position)}</span>
                  <span className="text-[13px] font-semibold text-white/45"> / {digit.format(view.total)}</span>
                  <span className="ml-2 rounded-md bg-white/[0.08] px-1.5 py-0.5 text-[11px] font-semibold text-white/70">{donePct} %</span>
                </p>
              </div>

              <div className="mt-2.5 flex items-center gap-1.5">
                {transportButton("Paso anterior (←)", () => (pause(), move(pos.current - 1)), <SkipBack className="h-4 w-4" />, { disabled: !view.total || view.position === 0 })}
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
                    aria-valuetext={`${view.label}, paso ${view.position} de ${view.total}`}
                    className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                  />
                  <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/[0.12] transition-[height] duration-200 group-hover:h-1.5">
                    <div className="h-full rounded-full bg-[#E65A28]" style={{ width: `${donePct}%` }} />
                  </div>
                  <div
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-[#E65A28]",
                      "shadow-[0_2px_8px_rgba(4,10,18,0.6)] transition-transform duration-200 group-hover:scale-110 peer-focus-visible:ring-4 peer-focus-visible:ring-[#E65A28]/40"
                    )}
                    style={{ left: `${donePct}%` }}
                  />
                </div>

                <div className="flex shrink-0 items-center rounded-full bg-white/[0.07] p-0.5" title="Velocidad: la secuencia completa dura 6 s a 1×">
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

        {/* loading / errors */}
        {(!ready || error) && (
          <StageLoader
            kind="Secuencia constructiva"
            title={title !== "Secuencia constructiva" ? title : name}
            subtitle={subtitle || description}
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
            note={
              progress?.fromCache
                ? "Los archivos no cambiaron en ACC: se abren desde la copia local de este equipo."
                : "La primera apertura descarga el modelo desde ACC; las siguientes usan la copia local mientras la versión en ACC no cambie."
            }
          >
            {heavyForThisPc && !error && (
              <p className="mt-5 flex gap-2 rounded-xl border border-amber-300/25 bg-amber-400/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-amber-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <span>
                  Modelo{triangles ? ` de ${Math.round(triangles / 1e6)} millones de triángulos` : " muy pesado"} con iluminación trazada: en gráficas
                  integradas puede ir lento. Mientras la cámara se mueve se dibuja una versión simplificada.
                </span>
              </p>
            )}
          </StageLoader>
        )}
      </div>
    </ViewerSheet>
  );
});

SequenceViewer.displayName = "SequenceViewer";
export default SequenceViewer;
