import React, { useState, useEffect, useMemo, lazy, Suspense } from "react";
import {
  Box,
  Plus,
  Search,
  Trash2,
  ExternalLink,
  Cpu,
  Info,
  Loader2,
  Sparkles,
  Star,
  Layers,
} from "lucide-react";
import { db } from "../config/firebase";
import { collection, getDocs, doc, deleteDoc, addDoc } from "firebase/firestore";
import { useAuth } from "../hooks/useAuth";
import { useModuleFavorites } from "../hooks/useModuleFavorites";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import LeanModuleShell from "../components/common/LeanModuleShell";
import SidebarFavoritesSection from "../components/common/SidebarFavoritesSection";
import { EditorialSheetHeader } from "../components/common/HermosilloEditorialPrimitives";

// PlayCanvas (~1.5 MB) loads only when a model stored in ACC is opened
const SplatViewer = lazy(() => import("../components/visualization/SplatViewer"));

interface SplatProject {
  id?: string;
  name: string;
  description: string;
  splatId: string;
  createdAt: string;
  createdBy: string;
  /** "acc": files in ACC Automation Playground › Visualization/<accDataset>, shown in the Hub's own viewer */
  source?: "superspl" | "acc";
  accDataset?: string;
  featured?: boolean;
}

const DEFAULT_DEMOS: SplatProject[] = [
  {
    id: "demo-1",
    name: "Demo Nave Industrial Hermosillo",
    description:
      "Escaneo por splatting de terracerías y cimentación de nave industrial principal.",
    splatId: "cd325d42",
    createdAt: new Date().toISOString(),
    createdBy: "Sistema",
  },
  {
    id: "demo-2",
    name: "Hangar de Mantenimiento Monterrey",
    description:
      "Reconstrucción tridimensional de techumbre y marcos rígidos de acero estructural.",
    splatId: "14a04d2b",
    createdAt: new Date().toISOString(),
    createdBy: "Sistema",
  },
];

// Models stored in ACC and shown in the Hub viewer. Defined here, not in Firestore, so they cannot be deleted by mistake.
// Appended at the bottom of the list so Innovation Hub Tec ITESM stays on top as the primary Gaussian Splat.
const FEATURED_PROJECTS: SplatProject[] = [
  {
    id: "acc-hmo-SampleClient",
    name: "HMO SampleClient",
    description:
      "Nave industrial HMO SampleClient reconstruida en Gaussian splatting desde el modelo de Unreal Engine 5.8: interior, exterior y contexto urbano.",
    splatId: "acc:3DGS HMO SampleClient",
    createdAt: "2026-11-06T12:00:00.000Z",
    createdBy: "Core Innovation",
    source: "acc",
    accDataset: "3DGS HMO SampleClient",
    featured: true,
  },
];

const isPrimarySplat = (p: SplatProject): boolean => {
  const n = (p.name || "").toLowerCase();
  return n.includes("itesm") || (n.includes("innovation hub") && n.includes("tec"));
};

const orderSplatProjects = (firestoreList: SplatProject[]): SplatProject[] => {
  const sorted = [...firestoreList].sort((a, b) => {
    const aPrimary = isPrimarySplat(a) ? 1 : 0;
    const bPrimary = isPrimarySplat(b) ? 1 : 0;
    if (aPrimary !== bPrimary) return bPrimary - aPrimary;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
  return [...sorted, ...FEATURED_PROJECTS];
};

const ThreeDGS = () => {
  const { user } = useAuth();
  const {
    favorites: splatFavorites,
    isFavorite: isSplatFavorite,
    toggleFavorite: toggleSplatFavorite,
    removeFavorite: removeSplatFavorite,
  } = useModuleFavorites("threeDgs");
  const [projects, setProjects] = useState<SplatProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeProject, setActiveProject] = useState<SplatProject | null>(null);
  const isAccProject = activeProject?.source === "acc" && !!activeProject.accDataset;

  // Create Modal State
  const [createOpen, setCreateOpen] = useState(false);
  const [newProject, setNewProject] = useState({
    name: "",
    description: "",
    splatIdOrUrl: "",
  });
  const [submitting, setSubmitting] = useState(false);

  // Load projects from Firestore
  const loadProjects = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(collection(db, "threeDGSProjects"));
      const list: SplatProject[] = [];
      snap.forEach((docSnap) => {
        list.push({
          id: docSnap.id,
          ...docSnap.data(),
        } as SplatProject);
      });

      if (list.length === 0) {
        const seedPromises = DEFAULT_DEMOS.map(async (demo) => {
          const docRef = await addDoc(collection(db, "threeDGSProjects"), {
            name: demo.name,
            description: demo.description,
            splatId: demo.splatId,
            createdAt: demo.createdAt,
            createdBy: demo.createdBy,
          });
          return { ...demo, id: docRef.id };
        });
        const seededList = await Promise.all(seedPromises);
        const ordered = orderSplatProjects(seededList);
        setProjects(ordered);
        setActiveProject(ordered[0] ?? null);
      } else {
        const ordered = orderSplatProjects(list);
        setProjects(ordered);
        setActiveProject(ordered[0] ?? null);
      }
    } catch (e) {
      console.error("Failed to load 3DGS projects", e);
      const ordered = orderSplatProjects(DEFAULT_DEMOS);
      setProjects(ordered);
      setActiveProject(ordered[0] ?? null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProjects();
  }, []);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.splatId.toLowerCase().includes(q)
    );
  }, [projects, searchQuery]);

  const extractSplatId = (input: string): string => {
    const clean = input.trim();
    if (!clean) return "";

    try {
      if (clean.includes("id=")) {
        const url = new URL(clean);
        const id = url.searchParams.get("id");
        if (id) return id;
      }
    } catch {
      // Ignore URL parsing errors and fallback to string matching
    }

    const match = clean.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (match && match[1]) return match[1];

    return clean;
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProject.name.trim() || !newProject.splatIdOrUrl.trim()) {
      alert("Por favor ingresa un nombre y un ID de Splatting válido.");
      return;
    }

    const splatId = extractSplatId(newProject.splatIdOrUrl);
    if (!splatId) {
      alert("No se pudo extraer un ID válido del campo suministrado.");
      return;
    }

    setSubmitting(true);
    try {
      const payload: Omit<SplatProject, "id"> = {
        name: newProject.name.trim(),
        description: newProject.description.trim(),
        splatId,
        createdAt: new Date().toISOString(),
        createdBy: user?.email || "usuario_hub",
      };

      const docRef = await addDoc(collection(db, "threeDGSProjects"), payload);
      const created: SplatProject = {
        id: docRef.id,
        ...payload,
      };

      const firestoreOnly = projects.filter((p) => !p.featured);
      const updatedList = orderSplatProjects([created, ...firestoreOnly]);
      setProjects(updatedList);
      setActiveProject(created);
      setCreateOpen(false);
      setNewProject({ name: "", description: "", splatIdOrUrl: "" });
      alert("Proyecto Gaussian Splatting creado exitosamente.");
    } catch (e) {
      console.error("Error creating 3DGS project", e);
      alert("Ocurrió un error al guardar el proyecto en la base de datos.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProject = async (projectId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const confirmed = window.confirm(
      "¿Estás seguro de que deseas eliminar este proyecto de Gaussian Splatting?"
    );
    if (!confirmed) return;

    try {
      await deleteDoc(doc(db, "threeDGSProjects", projectId));
      const updatedList = projects.filter((p) => p.id !== projectId);
      setProjects(updatedList);

      if (activeProject?.id === projectId) {
        setActiveProject(updatedList.length > 0 ? updatedList[0] : null);
      }
    } catch (e) {
      console.error("Error deleting 3DGS project", e);
      alert("Error al eliminar el proyecto de la base de datos.");
    }
  };

  const getViewerUrl = (splatId: string) => {
    return `https://superspl.at/s?id=${splatId}`;
  };

  return (
    <LeanModuleShell
      title="Visualizador 3DGS"
      badgeText="Grupo Hermosillo"
      expandedWidthClass="w-72"
      defaultCollapsed={false}
      secondaryBackLink={{
        to: "/visualization",
        label: "Visualization",
        icon: Layers,
      }}
      headerActions={
        <Button
          size="sm"
          onClick={() => setCreateOpen(true)}
          className="bg-[#E65A28] text-white hover:bg-[#d04e20] font-bold text-xs cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 mr-1.5" />
          <span className="hidden sm:inline">Crear Proyecto Splat</span>
        </Button>
      }
      sidebarExtraContent={(collapsed) => (
        <div className="pt-2 space-y-2">
          {/* Per-User Favorite 3DGS Models */}
          <SidebarFavoritesSection
            collapsed={collapsed}
            favorites={splatFavorites}
            activeProjectId={activeProject?.id}
            title="FAVORITOS 3DGS"
            onSelectFavorite={(fav) => {
              const found = projects.find((p) => p.id === fav.id);
              if (found) {
                setActiveProject(found);
              } else if (fav.splatId) {
                setActiveProject({
                  id: fav.id,
                  name: fav.name,
                  description: fav.description || "",
                  splatId: fav.splatId,
                  createdAt: fav.addedAt,
                  createdBy: user?.email || "Sistema",
                });
              }
            }}
            onRemoveFavorite={removeSplatFavorite}
            currentProject={
              activeProject?.id
                ? {
                    id: activeProject.id,
                    name: activeProject.name,
                    splatId: activeProject.splatId,
                    description: activeProject.description,
                  }
                : null
            }
            onToggleCurrentFavorite={() => {
              if (!activeProject?.id) return;
              toggleSplatFavorite({
                id: activeProject.id,
                name: activeProject.name,
                splatId: activeProject.splatId,
                description: activeProject.description,
              });
            }}
            isCurrentFavorite={isSplatFavorite(activeProject?.id)}
          />

          {!collapsed && (
            <div className="px-2 pt-1">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Buscar proyecto splat..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-sidebar-accent border border-sidebar-border text-white placeholder-slate-400 focus:outline-none focus:border-[#E65A28]"
                />
              </div>
            </div>
          )}

          {!collapsed && (
            <div className="px-3 pt-2 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Modelos Cargados ({filteredProjects.length})
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-[#E65A28] mb-1.5" />
              {!collapsed && (
                <p className="text-[11px] text-slate-400">Cargando...</p>
              )}
            </div>
          ) : filteredProjects.length === 0 ? (
            !collapsed && (
              <div className="text-center py-6 text-slate-400 text-xs border border-dashed border-sidebar-border rounded-xl mx-2 p-3">
                No se encontraron proyectos splatting.
              </div>
            )
          ) : (
            <div className="space-y-1 px-1">
              {filteredProjects.map((p) => {
                const isActive = activeProject?.id === p.id;
                if (collapsed) {
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setActiveProject(p)}
                      title={`${p.name} (ID: ${p.splatId})`}
                      className={cn(
                        "w-full flex items-center justify-center py-2.5 rounded-lg transition-all cursor-pointer",
                        isActive
                          ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-2xs"
                          : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-white"
                      )}
                    >
                      <Box className="w-4 h-4" />
                    </button>
                  );
                }

                return (
                  <div
                    key={p.id}
                    onClick={() => setActiveProject(p)}
                    className={cn(
                      "group p-3 rounded-xl border cursor-pointer transition-all flex flex-col gap-1 relative",
                      isActive
                        ? "bg-sidebar-primary text-sidebar-primary-foreground border-[#E65A28] shadow-2xs"
                        : "bg-sidebar-accent/40 hover:bg-sidebar-accent border-sidebar-border text-sidebar-foreground"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2 pr-12">
                      <h4
                        className={cn(
                          "text-xs font-bold truncate leading-snug",
                          isActive ? "text-white" : "text-slate-100"
                        )}
                      >
                        {p.name}
                      </h4>
                    </div>

                    <p
                      className={cn(
                        "text-[10px] line-clamp-2 leading-relaxed",
                        isActive ? "text-white/85" : "text-slate-400"
                      )}
                    >
                      {p.description || "Sin descripción proporcionada."}
                    </p>

                    <div className="flex items-center gap-1.5 mt-1">
                      <span
                        className={cn(
                          "px-1.5 py-0.5 rounded text-[9px] font-mono font-bold",
                          isActive
                            ? "bg-white/20 text-white"
                            : "bg-sidebar-accent text-slate-300"
                        )}
                      >
                        {p.source === "acc" ? "ACC · Visualization" : `ID: ${p.splatId}`}
                      </span>
                    </div>

                    <div className="absolute right-2 top-2.5 flex items-center gap-0.5">
                      {p.id && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSplatFavorite({
                              id: p.id!,
                              name: p.name,
                              splatId: p.splatId,
                              description: p.description,
                            });
                          }}
                          className={cn(
                            "p-1 rounded transition-colors cursor-pointer",
                            isSplatFavorite(p.id)
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 focus:opacity-100",
                            isActive
                              ? "hover:bg-black/20"
                              : "hover:bg-sidebar-accent"
                          )}
                          title={isSplatFavorite(p.id) ? "Quitar de favoritos" : "Guardar en favoritos"}
                        >
                          <Star
                            className={cn(
                              "w-3.5 h-3.5",
                              isSplatFavorite(p.id)
                                ? "fill-amber-400 text-amber-400"
                                : isActive
                                ? "text-white/80 hover:text-amber-300"
                                : "text-slate-400 hover:text-amber-400"
                            )}
                          />
                        </button>
                      )}
                      {p.id !== "demo-1" && p.id !== "demo-2" && !p.featured && (
                        <button
                          type="button"
                          onClick={(e) => handleDeleteProject(p.id!, e)}
                          className={cn(
                            "p-1 rounded transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer",
                            isActive
                              ? "text-white/80 hover:text-white hover:bg-black/20"
                              : "text-slate-400 hover:text-red-400 hover:bg-red-950/40"
                          )}
                          title="Eliminar Proyecto"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      sidebarFooter={(collapsed) =>
        !collapsed ? (
          <div className="px-2 py-1 text-[10px] text-slate-400 flex items-center justify-between">
            <span>3D Gaussian Splatting</span>
            <span className="font-mono font-bold text-[#FF6500]">
              {projects.length} modelos
            </span>
          </div>
        ) : null
      }
    >
      <div
        className={
          isAccProject
            ? "mx-auto flex h-full min-h-[680px] max-w-[1760px] flex-col p-3 sm:p-4"
            : "max-w-[1640px] mx-auto p-6 flex flex-col gap-5 min-h-full"
        }
      >
        {activeProject && isAccProject ? (
          /* Hub viewer: files streamed from ACC, quality chosen from this PC's graphics card */
          <Suspense
            fallback={
              <div className="flex-1 grid place-items-center rounded-[18px] border border-slate-200 bg-white p-2">
                <div className="grid h-full w-full place-items-center rounded-xl bg-[#0F1B2A]">
                  <Loader2 className="h-6 w-6 animate-spin text-[#E65A28]" />
                </div>
              </div>
            }
          >
            <SplatViewer
              key={activeProject.accDataset}
              dataset={activeProject.accDataset!}
              name={activeProject.name}
              description={activeProject.description}
              className="flex-1"
            />
          </Suspense>
        ) : activeProject ? (
          <>
            {/* Hermosillo Editorial Header Card */}
            <div className="bg-white rounded-xl border border-slate-200 border-t-[4px] border-t-[#E65A28] px-6 sm:px-8 py-5 shadow-xs">
              <EditorialSheetHeader
                title="Visualizador 3DGS · Captura de Realidad y Nubes de Puntos"
                subtitle={`ID Splat: ${activeProject.splatId} · Creado por ${activeProject.createdBy} (${new Date(activeProject.createdAt).toLocaleDateString()})`}
                compact
              />

              <div className="pt-3 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 bg-[#FFF3EB] text-[#E65A28] border border-[#FFD8BF] text-[10px] font-extrabold uppercase tracking-wider rounded-full flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-[#E65A28]" />
                      Gaussian Splatting Activo
                    </span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-extrabold text-[#173B59] leading-tight">
                    {activeProject.name}
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 max-w-3xl">
                    {activeProject.description}
                  </p>
                </div>

                <a
                  href={getViewerUrl(activeProject.splatId)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-shrink-0 text-xs font-bold text-[#173B59] hover:text-white bg-slate-100 hover:bg-[#173B59] px-4 py-2 rounded-xl border border-slate-200 transition-all flex items-center gap-1.5 self-start md:self-auto"
                >
                  <span>Abrir en Pantalla Completa</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            {/* Iframe Viewer Frame */}
            <div className="flex-1 bg-slate-900 rounded-xl border border-slate-200 border-t-[3px] border-t-[#173B59] shadow-md overflow-hidden relative min-h-[540px] flex flex-col">
              <iframe
                id="viewer"
                src={getViewerUrl(activeProject.splatId)}
                className="w-full flex-1 border-0 min-h-[540px]"
                allow="fullscreen; xr-spatial-tracking"
                title={`Splatting Viewer: ${activeProject.name}`}
              />
            </div>

            {/* Viewer documentation warning/tips */}
            <div className="bg-white rounded-xl border border-slate-200 p-4 flex gap-3 text-xs text-slate-700 shadow-2xs">
              <Info className="w-4 h-4 text-[#E65A28] flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-[#173B59]">
                  Controles de Navegación del Modelo 3DGS:
                </p>
                <p className="text-slate-600 mt-1">
                  • <strong className="text-[#173B59]">Click izquierdo + Arrastrar</strong>: Rotación del modelo alrededor del centro orbital.
                  {"  "}• <strong className="text-[#173B59]">Click derecho / Rueda + Arrastrar</strong>: Desplazamiento de cámara (Pan/Zoom).
                </p>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-12 bg-white rounded-xl border border-slate-200 border-t-[4px] border-t-[#E65A28] shadow-xs">
            <Box className="w-14 h-14 text-slate-300 mb-3" />
            <h3 className="text-lg font-extrabold text-[#173B59]">
              Ningún modelo splat seleccionado
            </h3>
            <p className="text-xs text-slate-500 mt-1.5 max-w-sm">
              Selecciona un proyecto de Gaussian Splatting en la barra lateral izquierda o haz clic en "Crear Proyecto Splat".
            </p>
          </div>
        )}
      </div>

      {/* ─── Create Project Dialog ─── */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md bg-white border rounded-2xl shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-[#173B59] flex items-center gap-2">
              <Cpu className="w-5 h-5 text-[#E65A28]" />
              Nuevo Proyecto Gaussian Splatting
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={handleCreateProject} className="space-y-4 py-3">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                Nombre del Proyecto
              </label>
              <Input
                type="text"
                placeholder="Ej. Nave Industrial MTY - Hangar A"
                required
                value={newProject.name}
                onChange={(e) =>
                  setNewProject({ ...newProject, name: e.target.value })
                }
                className="text-xs h-10"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                Descripción del Modelo
              </label>
              <Input
                type="text"
                placeholder="Ej. Reconstrucción tridimensional de terracerías de nave..."
                value={newProject.description}
                onChange={(e) =>
                  setNewProject({ ...newProject, description: e.target.value })
                }
                className="text-xs h-10"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wide flex items-center justify-between">
                <span>ID de Splatting o URL</span>
                <span className="text-[10px] text-slate-400 font-normal">
                  Soporta URLs de superspl.at
                </span>
              </label>
              <Input
                type="text"
                placeholder="Ej. cd325d42 o https://superspl.at/s?id=cd325d42"
                required
                value={newProject.splatIdOrUrl}
                onChange={(e) =>
                  setNewProject({
                    ...newProject,
                    splatIdOrUrl: e.target.value,
                  })
                }
                className="text-xs h-10"
              />
              <p className="text-[10px] text-slate-400 leading-normal">
                Ingresa el ID del splat en la plataforma <i>superspl.at</i> o directamente copia la URL del visualizador.
              </p>
            </div>

            <DialogFooter className="border-t pt-3 flex gap-2 justify-end mt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
                className="text-xs"
                disabled={submitting}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={submitting}
                className="text-xs bg-[#E65A28] text-white hover:bg-[#d04e20]"
              >
                {submitting ? "Guardando..." : "Crear Proyecto"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </LeanModuleShell>
  );
};

export default ThreeDGS;
