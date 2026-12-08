import React, { useEffect, useRef, useState } from "react";
import { Check, Keyboard, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import hermosilloLogoColor from "../../assets/hermosillo-logo-color.png";
import "./viewerChrome.css";

/*
 * Shared chrome for the Hub's visualization viewers (3DGS splats, construction sequence).
 * The page is a "sheet": header row (logo, project, actions), a navy stage that holds the 3-D view and its HUD,
 * and a title-block strip of live readouts underneath, like the title block of a drawing.
 * One accent (#E65A28) on navy (#0F1B2A stage, #173B59 ink). Numbers are always tabular.
 */

export const HUD_PANEL =
  "rounded-2xl border border-white/10 bg-[#0F1B2A]/85 text-white backdrop-blur-md " +
  "shadow-[0_18px_40px_-18px_rgba(4,10,18,0.85),inset_0_1px_0_rgba(255,255,255,0.06)]";

export const HUD_ICON_BUTTON =
  "grid h-8 w-8 place-items-center rounded-lg text-white/70 transition-colors duration-200 hover:bg-white/10 hover:text-white " +
  "active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70 cursor-pointer disabled:opacity-40 disabled:cursor-default";

export const HUD_LABEL = "text-[12px] font-medium text-white/50";

export function Keycap({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-grid h-6 min-w-[1.5rem] place-items-center rounded-md border border-white/15 bg-white/[0.06] px-1.5",
        "font-sans text-[11px] font-semibold text-white/85 shadow-[inset_0_-1px_0_rgba(255,255,255,0.08)]",
        className
      )}
    >
      {children}
    </kbd>
  );
}

// ------------------------------------------------------------------ sheet: header row + stage + title block

export type Readout = { label: string; value: React.ReactNode; title?: string; testId?: string; tone?: "default" | "accent" | "warn" };

type SheetProps = {
  kind: string;
  name: string;
  description?: string;
  actions?: React.ReactNode;
  banner?: React.ReactNode;
  readouts?: Readout[];
  children: React.ReactNode;
  className?: string;
};

export function ViewerSheet({ kind, name, description, actions, banner, readouts, children, className }: SheetProps) {
  return (
    <section className={cn("flex min-h-0 flex-col gap-3", className)} aria-label={`${kind}: ${name}`}>
      {banner}
      <div className="flex min-h-0 flex-1 flex-col rounded-[18px] border border-slate-200 bg-white p-2 shadow-[0_1px_2px_rgba(23,59,89,0.06),0_12px_32px_-20px_rgba(23,59,89,0.35)]">
        <header className="flex flex-wrap items-center gap-x-5 gap-y-3 px-3 pb-3 pt-2 sm:px-4">
          <img src={hermosilloLogoColor} alt="Grupo Hermosillo" className="h-7 w-auto shrink-0 select-none" draggable={false} />
          <span className="hidden h-9 w-px bg-slate-200 sm:block" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-semibold text-[#E65A28]">{kind}</p>
            <h1 className="truncate text-xl font-extrabold leading-tight tracking-[-0.01em] text-[#173B59]">{name}</h1>
            {description && <p className="mt-0.5 max-w-[78ch] text-[13px] leading-snug text-slate-600 [text-wrap:pretty]">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
        {children}
        {readouts && readouts.length > 0 && (
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-b-xl px-1 pt-2 sm:grid-cols-3 lg:flex lg:divide-x lg:divide-slate-200">
            {readouts.map((r) => (
              <div key={r.label} className="min-w-0 px-3 py-1.5 lg:flex-1 lg:first:flex-[2.2] lg:last:flex-[1.6]" title={r.title}>
                <dt className="text-[11px] font-medium text-slate-500">{r.label}</dt>
                <dd
                  data-testid={r.testId}
                  className={cn(
                    "truncate text-[13px] font-semibold tabular-nums",
                    r.tone === "accent" ? "text-[#E65A28]" : r.tone === "warn" ? "text-amber-600" : "text-[#173B59]"
                  )}
                >
                  {r.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </section>
  );
}

export function SheetButton({ children, onClick, primary, title }: { children: React.ReactNode; onClick: () => void; primary?: boolean; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold transition-colors duration-200 active:translate-y-px cursor-pointer",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/60 focus-visible:ring-offset-2",
        primary ? "bg-[#173B59] text-white hover:bg-[#12304a]" : "border border-slate-200 bg-white text-[#173B59] hover:bg-slate-50"
      )}
    >
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ stage frame (the element that goes fullscreen)

export const STAGE_CLASS = (fullscreen: boolean) =>
  cn(
    "relative min-h-[440px] flex-1 overflow-hidden bg-[#0F1B2A] outline-none select-none",
    "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#E65A28]/50",
    fullscreen ? "h-screen w-screen" : "rounded-xl"
  );

// ------------------------------------------------------------------ controls popover

export type KeyGroup = { keys: string[]; label: string };

export function ControlsPopover({ groups, className }: { groups: KeyGroup[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);
  return (
    <div ref={boxRef} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          HUD_PANEL,
          "inline-flex h-9 items-center gap-2 rounded-xl px-3 text-[12px] font-semibold text-white/80 hover:text-white cursor-pointer",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E65A28]/70"
        )}
      >
        <Keyboard className="h-4 w-4" /> Controles
      </button>
      {open && (
        <div role="dialog" aria-label="Controles" className={cn(HUD_PANEL, "absolute bottom-11 left-0 z-20 w-[300px] p-4 viz-pop")}>
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold">Controles</p>
            <button type="button" onClick={() => setOpen(false)} className={cn(HUD_ICON_BUTTON, "h-7 w-7")} aria-label="Cerrar">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <ul className="mt-3 space-y-2">
            {groups.map((g) => (
              <li key={g.label} className="flex items-center justify-between gap-3 text-[12px] text-white/70">
                <span>{g.label}</span>
                <span className="flex shrink-0 gap-1">
                  {g.keys.map((k) => (
                    <Keycap key={k}>{k}</Keycap>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ loading: ordered steps over a site grid

export type LoadStep = { label: string; state: "done" | "active" | "wait"; detail?: React.ReactNode; pct?: number; tag?: string };

export function StageLoader({
  kind,
  title,
  subtitle,
  steps,
  note,
  error,
  children,
}: {
  kind: string;
  title: string;
  subtitle?: string;
  steps: LoadStep[];
  note?: React.ReactNode;
  error?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="absolute inset-0 z-30 grid place-items-center overflow-hidden bg-[#0F1B2A]">
      {/* survey grid: 1 m and 5 m lines, fading out from the centre */}
      <div
        aria-hidden="true"
        className="absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]"
        style={{
          backgroundImage:
            "linear-gradient(rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.05) 1px, transparent 1px)," +
            "linear-gradient(rgba(255,255,255,0.025) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.025) 1px, transparent 1px)",
          backgroundSize: "120px 120px, 120px 120px, 24px 24px, 24px 24px",
          backgroundPosition: "center center",
        }}
      />
      <div className="relative w-[min(480px,86%)] text-white viz-rise">
        <p className="text-[12px] font-semibold text-[#E65A28]">{kind}</p>
        <h2 className="mt-1 text-[28px] font-extrabold leading-[1.1] tracking-[-0.02em] [text-wrap:balance]">{title}</h2>
        {subtitle && <p className="mt-1.5 text-[13px] text-white/55">{subtitle}</p>}
        {error ? (
          <div className="mt-6 rounded-2xl border border-red-300/25 bg-red-500/10 p-4 text-[13px] text-red-50">{error}</div>
        ) : (
          <ol className="mt-6 space-y-3.5">
            {steps.map((s, i) => (
              <li key={s.label + i} className="grid grid-cols-[22px_1fr] gap-x-3">
                <span
                  className={cn(
                    "mt-px grid h-[22px] w-[22px] place-items-center rounded-full text-[11px] font-bold tabular-nums",
                    s.state === "done" && "bg-[#E65A28] text-white",
                    s.state === "active" && "border border-[#E65A28] text-[#E65A28]",
                    s.state === "wait" && "border border-white/15 text-white/35"
                  )}
                >
                  {s.state === "done" ? <Check className="h-3 w-3" strokeWidth={3} /> : s.state === "active" ? <Loader2 className="h-3 w-3 animate-spin" /> : i + 1}
                </span>
                <div className="min-w-0">
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className={cn("font-semibold", s.state === "wait" ? "text-white/40" : "text-white/90")}>
                      {s.label}
                      {s.tag && <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/70">{s.tag}</span>}
                    </span>
                    {s.detail != null && <span className="shrink-0 text-[12px] tabular-nums text-white/55">{s.detail}</span>}
                  </div>
                  {s.pct != null && (
                    <div className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-white/10">
                      <i className="block h-full rounded-full bg-[#E65A28] transition-[width] duration-300 ease-out" style={{ width: `${s.pct}%` }} />
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
        {children}
        {note && !error && <p className="mt-5 text-[12px] leading-relaxed text-white/45">{note}</p>}
      </div>
    </div>
  );
}

export const mb = (bytes: number) => (bytes / 1e6).toFixed(0);

/** "NVIDIA GeForce RTX 5070 Ti Laptop GPU" -> "RTX 5070 Ti Laptop GPU" for the readout strip (full name in its tooltip). */
export const shortGpu = (name: string) =>
  name
    .replace(/\((R|TM)\)/g, "")
    .replace(/^NVIDIA GeForce /, "")
    .replace(/^AMD Radeon /, "Radeon ")
    .replace(/\s+/g, " ")
    .trim();
