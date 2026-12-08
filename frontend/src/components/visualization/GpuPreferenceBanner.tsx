import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Cpu, Loader2 } from "lucide-react";
import { detectBrowser, getGpuPreference, setHighPerformanceGpu, type GpuPreferenceState } from "../../lib/visualization/api";
import { formatVram, type GpuProfile } from "../../lib/visualization/gpuProfile";

/**
 * Shown when the browser renders on the integrated GPU while this PC has a dedicated one. Windows decides the
 * adapter per browser executable, so the fix is the per-user "High performance" graphics preference for that browser
 * (HKCU UserGpuPreferences, no admin) followed by a full browser restart.
 */
export default function GpuPreferenceBanner({ profile }: { profile: GpuProfile | null }) {
  const browser = useMemo(() => detectBrowser(), []);
  const [pref, setPref] = useState<GpuPreferenceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (profile?.mismatch && browser.key) getGpuPreference(browser.key).then((p) => !cancelled && setPref(p));
    return () => {
      cancelled = true;
    };
  }, [profile, browser.key]);

  if (!profile?.mismatch) return null;

  const apply = async () => {
    if (!browser.key) return;
    setBusy(true);
    try {
      setPref(await setHighPerformanceGpu(browser.key));
      setDone(true);
    } catch {
      setPref({ supported: false });
    } finally {
      setBusy(false);
    }
  };

  const set = done || pref?.preference === 2;
  return (
    <div className="bg-white rounded-xl border border-amber-200 border-l-[4px] border-l-amber-500 px-4 py-3 shadow-2xs flex flex-col md:flex-row md:items-center gap-3 text-xs">
      <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0" />
      <div className="flex-1 text-slate-700">
        <p className="font-bold text-[#173B59]">
          {browser.label} está usando la gráfica integrada ({profile.active?.name || ""})
        </p>
        <p className="mt-0.5 text-slate-600">
          Este equipo tiene <strong>{profile.dedicated?.name}</strong>
          {profile.dedicated?.vramBytes ? ` (${formatVram(profile.dedicated.vramBytes)})` : ""}. El modelo corre mucho mejor en la
          tarjeta dedicada.
          {set
            ? ` La preferencia de Windows ya está en "Alto rendimiento": cierra por completo ${browser.label} (todas sus ventanas) y vuelve a abrir el Hub.`
            : pref?.supported
            ? ` Un clic guarda la preferencia de Windows "Alto rendimiento" para ${browser.label}; después cierra el navegador y vuelve a abrir el Hub.`
            : ` En Windows: Configuración › Sistema › Pantalla › Gráficos › ${browser.label} › Alto rendimiento; después reinicia el navegador.`}
        </p>
      </div>
      {pref?.supported && !set && (
        <button
          type="button"
          onClick={apply}
          disabled={busy}
          className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-[#E65A28] hover:bg-[#d04e20] disabled:opacity-60 text-white font-bold px-4 py-2 cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}
          Usar la tarjeta dedicada
        </button>
      )}
    </div>
  );
}
