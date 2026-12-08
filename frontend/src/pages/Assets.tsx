import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../hooks/useAuth';
import ErrorBoundary from '../components/ErrorBoundary';
import APSViewer from '../components/APSViewer';
import { 
  Building2, Folder, Layers, BarChart3, Box, RotateCcw, Download, Share2, 
  Home, FileText, FileSpreadsheet, CheckCircle2, AlertCircle, HelpCircle, 
  Settings, RefreshCw, Filter, Search, ChevronRight, ChevronLeft, Globe, 
  Save, Sliders, CheckSquare, List, X, Building, FolderKanban, ArrowRight
} from 'lucide-react';
import { 
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell, 
  PieChart, Pie, Legend 
} from 'recharts';
import hermosilloLogoWhite from '../assets/hermosillo-logo-white.webp';
import hermosilloLogoSmall from '../assets/hermosillo-logo-small.png';

const API_BASE = "http://localhost:3001";
const axiosConfig = { withCredentials: true };

// Default Hermosillo Status Weights Formula
const DEFAULT_STATUS_WEIGHTS: Record<string, { weight: number; color: string }> = {
  "Creado (Default)": { weight: 0.0, color: "#EA580C" },
  "Creado": { weight: 0.0, color: "#EA580C" },
  "En Proceso": { weight: 0.16, color: "#3B82F6" },
  "Soldado": { weight: 0.25, color: "#F59E0B" },
  "Fabricado": { weight: 0.32, color: "#D97706" },
  "Embarque": { weight: 0.48, color: "#8B5CF6" },
  "En Sitio": { weight: 0.64, color: "#06B6D4" },
  "Montado": { weight: 0.90, color: "#16A34A" },
  "Liberado": { weight: 1.0, color: "#15803D" }
};

interface Asset {
  id: string;
  clientAssetId?: string;
  barcode?: string;
  categoryId?: string;
  categoryName?: string;
  statusId?: string;
  statusName?: string;
  statusColor?: string;
  locationId?: string;
  locationName?: string;
  zone?: string;
  fase?: string;
  marca?: string;
  codigoSAP?: string;
  aislamiento?: string;
  customAttributes?: Record<string, any>;
  weightKg?: number;
}

const Assets: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Navigation & View Tabs
  const [activeTab, setActiveTab] = useState<'proyectos' | 'dashboard' | 'model' | 'table' | 'config'>('proyectos');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Hub & Project Selection
  const [hubs, setHubs] = useState<any[]>([]);
  const [projects, setProjects] = useState<any[]>([]);
  const [selectedHubId, setSelectedHubId] = useState<string>('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedProjectName, setSelectedProjectName] = useState<string>('TIJ Stryker Eagle, Tijuana OTIJ194');
  
  // Project Search Filter Input
  const [projectSearchInput, setProjectSearchInput] = useState('');

  // Model Auto Discovery & Interactive ACC Folder Browser State
  const [modelUrn, setModelUrn] = useState<string>('dXJuOmFkc2sub2JqZWN0czpvcy5vYmplY3Q6c2FtcGxlX2JpbV9tb2RlbHMvU3RyeWtlcl9FYWdsZV9USUoucnZ0');
  const [modelFileName, setModelFileName] = useState<string>('Stryker Eagle.rvt');
  const [availableModels, setAvailableModels] = useState<any[]>([]);
  const [loadingModels, setLoadingModels] = useState<boolean>(false);

  // ACC Folder Navigation State
  const [folderBreadcrumbs, setFolderBreadcrumbs] = useState<{ id: string; name: string }[]>([]);
  const [currentFolderItems, setCurrentFolderItems] = useState<any[]>([]);
  const [loadingFolderItems, setLoadingFolderItems] = useState<boolean>(false);

  // Assets Data
  const [loading, setLoading] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]);

  // Project Config (Status Weights)
  const [statusWeights, setStatusWeights] = useState<Record<string, { weight: number; color: string }>>(DEFAULT_STATUS_WEIGHTS);

  // Filters State
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterZone, setFilterZone] = useState<string>('all');
  const [filterMarca, setFilterMarca] = useState<string>('all');
  const [filterAislamiento, setFilterAislamiento] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // 3D Inspector Modal State
  const [selected3DAsset, setSelected3DAsset] = useState<Asset | null>(null);

  // Fetch Top Folders for Interactive Browser and auto-expand Project Files
  const fetchTopFolders = async (projectId: string) => {
    setLoadingFolderItems(true);
    try {
      const res = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/top-folders?hubId=${selectedHubId}`, axiosConfig);
      const topItems = res.data || [];
      if (topItems.length > 0) {
        const pf = topItems.find((f: any) => f.name === 'Project Files' || f.name === 'Archivos del proyecto') || topItems[0];
        try {
          const contentsRes = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/folders/${pf.id}/contents`, axiosConfig);
          setFolderBreadcrumbs([{ id: pf.id, name: pf.name || 'Project Files' }]);
          setCurrentFolderItems(contentsRes.data || []);
        } catch (err) {
          setFolderBreadcrumbs([{ id: 'root', name: 'Project Files' }]);
          setCurrentFolderItems(topItems);
        }
      } else {
        setFolderBreadcrumbs([{ id: 'root', name: 'Project Files' }]);
        setCurrentFolderItems([]);
      }
    } catch (e) {
      console.warn("Could not load top folders", e);
    } finally {
      setLoadingFolderItems(false);
    }
  };

  // Open Subfolder
  const openSubFolder = async (folderId: string, folderName: string) => {
    setLoadingFolderItems(true);
    try {
      const res = await axios.get(`${API_BASE}/api/assets/projects/${selectedProjectId}/folders/${folderId}/contents`, axiosConfig);
      const items = res.data || [];
      setFolderBreadcrumbs(prev => [...prev, { id: folderId, name: folderName }]);
      setCurrentFolderItems(items);
    } catch (e) {
      console.warn("Could not open folder", e);
    } finally {
      setLoadingFolderItems(false);
    }
  };

  // Navigate Breadcrumb
  const navigateBreadcrumb = async (index: number) => {
    if (index === 0) {
      if (selectedProjectId) fetchTopFolders(selectedProjectId);
      return;
    }
    const target = folderBreadcrumbs[index];
    setLoadingFolderItems(true);
    try {
      const res = await axios.get(`${API_BASE}/api/assets/projects/${selectedProjectId}/folders/${target.id}/contents`, axiosConfig);
      setFolderBreadcrumbs(prev => prev.slice(0, index + 1));
      setCurrentFolderItems(res.data || []);
    } catch (e) {
      console.warn("Could not navigate breadcrumb", e);
    } finally {
      setLoadingFolderItems(false);
    }
  };

  // Fetch Hubs & Projects automatically on mount (3LO User OAuth + 2LO Admin SDK)
  useEffect(() => {
    const fetchAllData = async () => {
      setLoading(true);
      try {
        let allProjects: any[] = [];
        let fetchedHubs: any[] = [];

        // 1. Fetch 3LO hubs & projects (Logged-in User ACC OAuth Session)
        try {
          const qaHubsRes = await axios.get(`${API_BASE}/api/qa/hubs`, axiosConfig);
          if (qaHubsRes.data && Array.isArray(qaHubsRes.data) && qaHubsRes.data.length > 0) {
            fetchedHubs = qaHubsRes.data;
            setHubs(fetchedHubs);

            const projPromises = fetchedHubs.map(h => 
              axios.get(`${API_BASE}/api/qa/hubs/${h.id}/projects`, axiosConfig)
                .then(r => r.data || [])
                .catch(() => [])
            );

            const results = await Promise.all(projPromises);
            results.forEach(pList => {
              if (Array.isArray(pList)) allProjects = allProjects.concat(pList);
            });
          }
        } catch (e) {
          console.warn("3LO hubs fetch failed", e);
        }

        // 2. Fetch 2LO hubs & projects (Admin Account SDK)
        try {
          const execHubsRes = await axios.get(`${API_BASE}/api/executive/hubs`, axiosConfig);
          const execHubs = execHubsRes.data || [];
          if (fetchedHubs.length === 0) setHubs(execHubs);

          const execPromises = execHubs.map((h: any) =>
            axios.get(`${API_BASE}/api/executive/account/${h.id}/projects`, axiosConfig)
              .then(r => r.data || [])
              .catch(() => [])
          );

          const execResults = await Promise.all(execPromises);
          execResults.forEach(pList => {
            if (Array.isArray(pList)) allProjects = allProjects.concat(pList);
          });
        } catch (e) {
          console.warn("2LO hubs fetch failed", e);
        }

        // 3. Deduplicate by clean project ID (stripping 'b.' prefix to unify 3LO and 2LO IDs)
        const map = new Map();
        allProjects.forEach((p: any) => {
          if (p && p.id) {
            const rawId = String(p.id);
            const cleanId = rawId.startsWith("b.") ? rawId.substring(2) : rawId;
            if (!map.has(cleanId)) {
              map.set(cleanId, {
                id: `b.${cleanId}`,
                name: p.name || p.projectName || "Proyecto ACC",
                hubId: p.hubId || (fetchedHubs[0] ? fetchedHubs[0].id : '')
              });
            }
          }
        });

        const uniqueProjects = Array.from(map.values());

        if (uniqueProjects.length > 0) {
          setProjects(uniqueProjects);
          if (fetchedHubs[0]) setSelectedHubId(fetchedHubs[0].id);
        } else {
          // Only fallback to demo projects if 0 ACC projects returned
          setProjects([
            { id: "OTIJ194", name: "TIJ Stryker Eagle, Tijuana OTIJ194" },
            { id: "VESTA05", name: "EAA24814 SampleClient Park C2, Mexicali" },
            { id: "MTY2026", name: "Naves Industriales MTY 2026" },
            { id: "SILAO04", name: "Planta Automotriz Silao Bajío" }
          ]);
        }
      } catch (err) {
        console.warn("Project fetch error", err);
      } finally {
        setLoading(false);
      }
    };

    fetchAllData();
    seedDemoData();
  }, []);

  // Seed Realistic Demo Data matching screenshot
  const seedDemoData = () => {
    const demoZones = ["CND ZONA 1", "STM ZONA 2", "N2 ZONA 9", "CHWS ZONA 4", "ETO ZONA 5", "CHWR ZONA 6", "N2 ZONA 3", "CANOPY ZONA 7"];
    const demoCategories = ["Angulo", "Joist", "Cubierta C1", "Mezzanine C2", "Columnas C3"];
    const demoMarcas = ["CL1", "J3S", "J3", "C1", "M2", "TR4"];
    const demoStatuses = [
      { name: "Creado (Default)", count: 12233, color: "#EA580C" },
      { name: "Soldado", count: 303, color: "#F59E0B" },
      { name: "Fabricado", count: 109, color: "#D97706" },
      { name: "Montado", count: 69, color: "#16A34A" }
    ];

    const items: Asset[] = [];
    let counter = 1;

    demoStatuses.forEach(st => {
      for (let i = 0; i < Math.min(st.count, 400); i++) {
        const zone = demoZones[i % demoZones.length];
        const category = demoCategories[i % demoCategories.length];
        const marca = demoMarcas[i % demoMarcas.length];
        items.push({
          id: `001457448-0001-${String(counter).padStart(5, '0')}`,
          clientAssetId: `ELE-${counter}`,
          barcode: `001463655-${String(counter).padStart(4, '0')}-0`,
          categoryName: category,
          statusName: st.name,
          statusColor: st.color,
          zone: zone,
          fase: `F0${(i % 6) + 1}`,
          marca: marca,
          codigoSAP: "403097288",
          aislamiento: i % 2 === 0 ? "Sí" : "No",
          weightKg: Math.floor(Math.random() * 500) + 100
        });
        counter++;
      }
    });

    setAssets(items);
  };

  // Fetch Assets & Config & Model URN from Backend when project is selected
  const loadProjectAssets = async (projectId: string) => {
    setLoading(true);
    try {
      // 1. Fetch Model URN auto-discovery
      try {
        const urnRes = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/model-urn?hubId=${selectedHubId}`, axiosConfig);
        if (urnRes.data && urnRes.data.urn) {
          setModelUrn(urnRes.data.urn);
          if (urnRes.data.fileName) setModelFileName(urnRes.data.fileName);
        }
      } catch (e) {
        console.warn("Could not auto-discover model URN", e);
      }

      // 1b. Fetch Available Models in project folders for Config Model Selector
      setLoadingModels(true);
      try {
        const modelsRes = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/models?hubId=${selectedHubId}`, axiosConfig);
        setAvailableModels(modelsRes.data || []);
      } catch (e) {
        setAvailableModels([]);
      } finally {
        setLoadingModels(false);
      }

      // 1c. Fetch Top Folders for Interactive ACC Browser
      fetchTopFolders(projectId);

      // 2. Fetch Config from Firestore (Status Weights & Saved 3D Model)
      let savedConfig: Record<string, { weight: number; color: string }> = {};
      try {
        const configRes = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/config`, axiosConfig);
        if (configRes.data) {
          if (configRes.data.statusWeights) {
            savedConfig = configRes.data.statusWeights;
          }
          if (configRes.data.selectedModelUrn) {
            setModelUrn(configRes.data.selectedModelUrn);
          }
          if (configRes.data.selectedModelFileName) {
            setModelFileName(configRes.data.selectedModelFileName);
          }
        }
      } catch (e) {
        console.warn("Could not load project config", e);
      }

      // 3. Fetch Assets
      const assetsRes = await axios.get(`${API_BASE}/api/assets/projects/${projectId}/assets`, axiosConfig);
      const apiAssets = assetsRes.data || [];

      if (apiAssets.length === 0) {
        seedDemoData();
      } else {
        const isUUID = (str: any) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(str);
        const uuidMap: Record<string, string> = {};
        const fallbackLabels = ["Fabricado", "Embarque", "En Sitio", "Montado", "Liberado"];
        let uuidCount = 0;

        const cleanStatusName = (raw: string) => {
          if (!raw) return "Creado (Default)";
          if (isUUID(raw)) {
            if (!uuidMap[raw]) {
              uuidMap[raw] = fallbackLabels[uuidCount] || `Estatus ${uuidCount + 1}`;
              uuidCount++;
            }
            return uuidMap[raw];
          }
          return raw;
        };

        const parsedAssets: Asset[] = apiAssets.map((a: any) => {
          const rawStatus = cleanStatusName(a.statusName || a.statusId);
          return {
            id: a.clientAssetId || a.id,
            clientAssetId: a.clientAssetId || a.id.substring(0, 8),
            barcode: a.barcode || a.clientAssetId || a.id,
            categoryId: a.categoryId,
            categoryName: a.categoryName || a.categoryId || "Structural",
            statusId: a.statusId,
            statusName: rawStatus,
            statusColor: a.statusColor || "#EA580C",
            zone: a.fase || a.zone || a.locationName || "F06",
            fase: a.fase || "F06",
            marca: a.marca || "CL1",
            codigoSAP: a.codigoSAP || "403097288",
            aislamiento: a.customAttributes?.aislamiento || "No",
            weightKg: a.customAttributes?.weightKg || 250
          };
        });

        // Dynamically discover all unique statuses in this project
        const discoveredStatuses = Array.from(new Set(parsedAssets.map(a => a.statusName || "Creado (Default)")));
        const mergedWeights: Record<string, { weight: number; color: string }> = { ...savedConfig };

        discoveredStatuses.forEach(st => {
          if (!mergedWeights[st]) {
            // Check default Hermosillo weight formula
            if (DEFAULT_STATUS_WEIGHTS[st]) {
              mergedWeights[st] = DEFAULT_STATUS_WEIGHTS[st];
            } else {
              // Newly discovered status starts at 0.0 (0%) until configured
              mergedWeights[st] = { weight: 0.0, color: "#94A3B8" };
            }
          }
        });

        setStatusWeights(mergedWeights);
        setAssets(parsedAssets);
      }
    } catch (err) {
      console.warn("Could not load APS Assets, seeding demo dashboard data:", err);
      seedDemoData();
    } finally {
      setLoading(false);
    }
  };

  const handleSelectProject = (proj: any) => {
    setSelectedProjectId(proj.id);
    setSelectedProjectName(proj.name || proj.projectName || "Proyecto Seleccionado");
    loadProjectAssets(proj.id);
    setActiveTab('dashboard');
  };

  // Reset Filters
  const handleResetFilters = () => {
    setFilterCategory('all');
    setFilterStatus('all');
    setFilterZone('all');
    setFilterMarca('all');
    setFilterAislamiento('all');
    setSearchQuery('');
  };

  // Filtered Assets Calculation
  const filteredAssets = useMemo(() => {
    return assets.filter(a => {
      if (filterCategory !== 'all' && a.categoryName !== filterCategory) return false;
      if (filterStatus !== 'all' && a.statusName !== filterStatus) return false;
      if (filterZone !== 'all' && a.zone !== filterZone) return false;
      if (filterMarca !== 'all' && a.marca !== filterMarca) return false;
      if (filterAislamiento !== 'all' && a.aislamiento !== filterAislamiento) return false;
      if (searchQuery.trim() !== '') {
        const q = searchQuery.toLowerCase();
        const matchId = a.id.toLowerCase().includes(q);
        const matchMarca = (a.marca || '').toLowerCase().includes(q);
        const matchZone = (a.zone || '').toLowerCase().includes(q);
        if (!matchId && !matchMarca && !matchZone) return false;
      }
      return true;
    });
  }, [assets, filterCategory, filterStatus, filterZone, filterMarca, filterAislamiento, searchQuery]);

  // Derived Metrics & Summaries
  const totalAssetsCount = filteredAssets.length;

  const completedAssetsCount = useMemo(() => {
    return filteredAssets.filter(a => a.statusName === 'Montado' || a.statusName === 'Liberado').length;
  }, [filteredAssets]);

  const totalWeightedProgress = useMemo(() => {
    if (totalAssetsCount === 0) return 0;
    const totalScore = filteredAssets.reduce((sum, a) => {
      const weightInfo = statusWeights[a.statusName || 'Creado (Default)'] || { weight: 0.0 };
      return sum + weightInfo.weight;
    }, 0);
    return Math.round((totalScore / totalAssetsCount) * 1000) / 1000;
  }, [filteredAssets, statusWeights, totalAssetsCount]);

  // Status Distribution Data
  const statusDistribution = useMemo(() => {
    const counts: Record<string, number> = {};
    filteredAssets.forEach(a => {
      const st = a.statusName || 'Creado (Default)';
      counts[st] = (counts[st] || 0) + 1;
    });
    return Object.keys(counts).map(st => ({
      name: st,
      count: counts[st],
      color: statusWeights[st]?.color || "#EA580C"
    })).sort((a, b) => b.count - a.count);
  }, [filteredAssets, statusWeights]);

  // Zone Distribution Data
  const zoneDistribution = useMemo(() => {
    const counts: Record<string, number> = {};
    filteredAssets.forEach(a => {
      const z = a.zone || 'General';
      counts[z] = (counts[z] || 0) + 1;
    });
    return Object.keys(counts).map(z => ({
      name: z,
      count: counts[z]
    })).sort((a, b) => b.count - a.count);
  }, [filteredAssets]);

  // Filtered Project Search Grid
  const searchedProjectsList = useMemo(() => {
    if (!projectSearchInput.trim()) return projects;
    const q = projectSearchInput.toLowerCase();
    return projects.filter(p => (p.name || p.projectName || '').toLowerCase().includes(q) || (p.id || '').toLowerCase().includes(q));
  }, [projects, projectSearchInput]);

  // Unique Filter Options
  const categoriesList = useMemo(() => Array.from(new Set(assets.map(a => a.categoryName).filter(Boolean))), [assets]);
  const statusesList = useMemo(() => Array.from(new Set(assets.map(a => a.statusName).filter(Boolean))), [assets]);
  const zonesList = useMemo(() => Array.from(new Set(assets.map(a => a.zone).filter(Boolean))), [assets]);
  const marcasList = useMemo(() => Array.from(new Set(assets.map(a => a.marca).filter(Boolean))), [assets]);
  const aislamientosList = useMemo(() => Array.from(new Set(assets.map(a => a.aislamiento).filter(Boolean))), [assets]);

  // Update Asset Status Action
  const handleUpdateAssetStatus = async (assetId: string, newStatusName: string) => {
    const newColor = statusWeights[newStatusName]?.color || "#EA580C";
    setAssets(prev => prev.map(a => a.id === assetId ? { ...a, statusName: newStatusName, statusColor: newColor } : a));
    if (selected3DAsset && selected3DAsset.id === assetId) {
      setSelected3DAsset(prev => prev ? { ...prev, statusName: newStatusName, statusColor: newColor } : null);
    }
    if (selectedProjectId) {
      try {
        await axios.patch(`${API_BASE}/api/assets/projects/${selectedProjectId}/assets/${assetId}`, { statusId: newStatusName }, axiosConfig);
      } catch (e) {
        console.warn("Could not patch status to ACC, saved locally", e);
      }
    }
  };

  // Export CSV / Excel
  const handleExportCSV = () => {
    let csv = "ID,Marca,Fase,Categoria,Codigo SAP,Barcode (QR Code),Status,Completado\n";
    filteredAssets.forEach(a => {
      const weight = statusWeights[a.statusName || 'Creado (Default)']?.weight || 0;
      csv += `"${a.id}","${a.marca || ''}","${a.fase || a.zone || ''}","${a.categoryName || ''}","${a.codigoSAP || ''}","${a.barcode || a.id}","${a.statusName || ''}",${weight}\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Assets_Export_QR_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Save Config to Firestore
  const handleSaveConfig = async () => {
    if (!selectedProjectId) {
      alert("Selecciona un proyecto para guardar la configuración.");
      return;
    }
    try {
      await axios.post(`${API_BASE}/api/assets/projects/${selectedProjectId}/config`, { 
        statusWeights,
        selectedModelUrn: modelUrn,
        selectedModelFileName: modelFileName
      }, axiosConfig);
      alert("Configuración de ponderaciones y modelo 3D guardada correctamente.");
    } catch (e) {
      alert("Error al guardar la configuración.");
    }
  };

  return (
    <div className="flex h-screen w-full bg-[#EAEFF4] overflow-hidden">
      {/* Left Navigation Sidebar */}
      <aside className={`relative flex flex-col bg-[#1e293b] text-white transition-all duration-300 z-[60] shrink-0 ${sidebarCollapsed ? 'w-16' : 'w-56'}`}>
        <div className="h-16 flex items-center px-4 border-b border-slate-700/50 shrink-0 overflow-hidden">
          <img src={hermosilloLogoWhite} alt="Hermosillo Logo" className={`h-8 w-auto object-contain transition-all ${sidebarCollapsed ? 'opacity-0 w-0 absolute' : 'opacity-100'}`} />
          <img src={hermosilloLogoSmall} alt="Hermosillo Icon" className={`h-8 w-8 object-contain transition-all mx-auto ${sidebarCollapsed ? 'opacity-100' : 'opacity-0 absolute'}`} />
        </div>

        {/* Sidebar Menu */}
        <nav className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
          <button onClick={() => navigate('/')} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-slate-300 hover:bg-slate-700/60 hover:text-white transition">
            <Home className="w-5 h-5 flex-shrink-0 text-slate-400" />
            {!sidebarCollapsed && <span className="text-xs font-semibold">Home</span>}
          </button>

          <div className="pt-2 pb-1 border-t border-slate-700/40">
            {!sidebarCollapsed && <p className="px-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">Workspace</p>}
            
            <button onClick={() => setActiveTab('proyectos')} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${activeTab === 'proyectos' ? 'bg-[#3860B2] text-white shadow-md font-bold' : 'text-slate-300 hover:bg-slate-700/60'}`}>
              <FolderKanban className="w-5 h-5 flex-shrink-0" />
              {!sidebarCollapsed && <span className="text-xs">Proyectos</span>}
            </button>

            <button onClick={() => setActiveTab('dashboard')} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${activeTab === 'dashboard' ? 'bg-[#3860B2] text-white shadow-md font-bold' : 'text-slate-300 hover:bg-slate-700/60'}`}>
              <BarChart3 className="w-5 h-5 flex-shrink-0" />
              {!sidebarCollapsed && <span className="text-xs">Dashboard</span>}
            </button>

            <button onClick={() => setActiveTab('model')} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${activeTab === 'model' ? 'bg-[#3860B2] text-white shadow-md font-bold' : 'text-slate-300 hover:bg-slate-700/60'}`}>
              <Box className="w-5 h-5 flex-shrink-0" />
              {!sidebarCollapsed && <span className="text-xs">Modelo 3D</span>}
            </button>

            <button onClick={() => setActiveTab('table')} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${activeTab === 'table' ? 'bg-[#3860B2] text-white shadow-md font-bold' : 'text-slate-300 hover:bg-slate-700/60'}`}>
              <List className="w-5 h-5 flex-shrink-0" />
              {!sidebarCollapsed && <span className="text-xs">Elementos</span>}
            </button>

            <button onClick={() => setActiveTab('config')} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition ${activeTab === 'config' ? 'bg-[#3860B2] text-white shadow-md font-bold' : 'text-slate-300 hover:bg-slate-700/60'}`}>
              <Sliders className="w-5 h-5 flex-shrink-0" />
              {!sidebarCollapsed && <span className="text-xs">Configuración</span>}
            </button>
          </div>
        </nav>

        <div className="p-2 border-t border-slate-700/50 shrink-0">
          <a
            href="mailto:user@example.com?subject=Soporte%20Core%20Innovation%20Hub"
            title="Contactar soporte: user@example.com"
            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-slate-300 hover:bg-slate-700/60 hover:text-white transition"
          >
            <HelpCircle className="w-5 h-5 flex-shrink-0 text-slate-400" />
            {!sidebarCollapsed && <span className="text-xs font-semibold">Ayuda</span>}
          </a>
        </div>

        {/* Collapse Toggle */}
        <button onClick={() => setSidebarCollapsed(!sidebarCollapsed)} className="absolute -right-3 top-20 w-6 h-6 rounded-full bg-white border border-gray-300 shadow-md flex items-center justify-center text-gray-600 hover:text-primary transition z-50">
          {sidebarCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronLeft className="w-3 h-3" />}
        </button>
      </aside>

      {/* Main Container */}
      <div className="flex-1 flex flex-col overflow-hidden">
        
        {/* Header Bar */}
        <header className="bg-white border-b border-gray-200 px-6 py-3 flex flex-wrap items-center justify-between gap-4 shrink-0 shadow-sm z-10">
          <div className="flex items-center gap-3">
            <h1 className="text-lg font-bold text-gray-800 tracking-tight">
              {selectedProjectId ? selectedProjectName : 'Gestión de Assets'} <span className="text-gray-400 font-normal">| Assets Overview</span>
            </h1>
          </div>

          <div className="flex items-center gap-3">
            {/* Change Project Button */}
            <button 
              onClick={() => setActiveTab('proyectos')} 
              className="flex items-center gap-2 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-xs font-bold transition border border-gray-200"
            >
              <FolderKanban className="w-3.5 h-3.5 text-primary" />
              <span>Cambiar Proyecto</span>
            </button>

            {/* Element Counter Badge */}
            <div className="flex items-center gap-2 bg-gray-100 px-3 py-1.5 rounded-lg border border-gray-200 text-xs">
              <span className="text-gray-500 font-medium">Elementos Completados</span>
              <span className="font-bold text-gray-800">{completedAssetsCount.toLocaleString()}</span>
              <span className="text-gray-400">/</span>
              <span className="font-bold text-gray-600">{totalAssetsCount.toLocaleString()}</span>
            </div>

            {/* Reset Filters */}
            <button onClick={handleResetFilters} className="bg-[#E65A28] text-white hover:bg-[#d04e20] text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 shadow-sm transition">
              <RotateCcw className="w-3.5 h-3.5" /> Reset Filters
            </button>

            {/* Export CSV */}
            <button onClick={handleExportCSV} className="bg-emerald-600 text-white hover:bg-emerald-700 text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 shadow-sm transition">
              <Download className="w-3.5 h-3.5" /> Excel
            </button>
          </div>
        </header>

        {/* Filters Strip */}
        {activeTab !== 'proyectos' && (
          <div className="bg-white border-b border-gray-200 px-6 py-2.5 flex flex-wrap items-center gap-3 text-xs shrink-0 shadow-sm">
            <div className="flex items-center gap-1 text-gray-400 font-bold uppercase tracking-wider text-[10px] mr-1">
              <Filter className="w-3.5 h-3.5" /> Filtros:
            </div>

            <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)} className="border-gray-200 rounded-lg text-xs h-8 bg-gray-50/50 font-medium">
              <option value="all">Category (Todas)</option>
              {categoriesList.map(c => <option key={c} value={c}>{c}</option>)}
            </select>

            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} className="border-gray-200 rounded-lg text-xs h-8 bg-gray-50/50 font-medium">
              <option value="all">Status (Todos)</option>
              {statusesList.map(s => <option key={s} value={s}>{s}</option>)}
            </select>

            <select value={filterZone} onChange={e => setFilterZone(e.target.value)} className="border-gray-200 rounded-lg text-xs h-8 bg-gray-50/50 font-medium">
              <option value="all">Zona (Todas)</option>
              {zonesList.map(z => <option key={z} value={z}>{z}</option>)}
            </select>

            <select value={filterMarca} onChange={e => setFilterMarca(e.target.value)} className="border-gray-200 rounded-lg text-xs h-8 bg-gray-50/50 font-medium">
              <option value="all">Marca (Todas)</option>
              {marcasList.map(m => <option key={m} value={m}>{m}</option>)}
            </select>

            <select value={filterAislamiento} onChange={e => setFilterAislamiento(e.target.value)} className="border-gray-200 rounded-lg text-xs h-8 bg-gray-50/50 font-medium">
              <option value="all">Aislamiento (Todos)</option>
              {aislamientosList.map(a => <option key={a} value={a}>{a}</option>)}
            </select>

            <div className="relative flex-1 max-w-xs ml-auto">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-gray-400" />
              <input type="text" placeholder="Buscar por ID o marca..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className="w-full pl-8 pr-3 py-1.5 border-gray-200 rounded-lg text-xs bg-gray-50/50 focus:bg-white" />
            </div>
          </div>
        )}

        {/* View Tab Body */}
        <main className="flex-1 p-6 overflow-y-auto">
          
          {/* Landing Projects Cards Overview (Matching LEAN) */}
          {activeTab === 'proyectos' && (
            <div className="max-w-6xl mx-auto space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
                <div>
                  <h2 className="text-xl font-bold text-gray-900 tracking-tight">Proyectos de Assets</h2>
                  <p className="text-xs text-gray-500 mt-1">Selecciona un proyecto para acceder al modelo 3D, estatus y tablero de avance ponderado.</p>
                </div>
                <div className="relative w-full md:w-80">
                  <Search className="w-4 h-4 absolute left-3 top-3 text-gray-400" />
                  <input
                    type="text"
                    placeholder="Buscar proyecto por nombre..."
                    value={projectSearchInput}
                    onChange={(e) => setProjectSearchInput(e.target.value)}
                    className="w-full pl-9 pr-4 py-2 border border-gray-200 rounded-xl text-xs bg-gray-50 focus:bg-white focus:ring-primary focus:border-primary"
                  />
                </div>
              </div>

              {/* Projects Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {searchedProjectsList.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => handleSelectProject(p)}
                    className={`bg-white rounded-2xl p-5 border transition-all duration-200 cursor-pointer shadow-sm hover:shadow-md group flex flex-col justify-between ${
                      selectedProjectId === p.id ? 'border-primary ring-2 ring-primary/20' : 'border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <div className="w-10 h-10 rounded-xl bg-orange-50 border border-orange-100 flex items-center justify-center text-primary group-hover:bg-primary group-hover:text-white transition">
                          <Building className="w-5 h-5" />
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-100">Activo</span>
                      </div>
                      <h3 className="font-bold text-sm text-gray-800 group-hover:text-primary transition-colors leading-snug">{p.name || p.projectName}</h3>
                      <p className="text-[11px] text-gray-400 font-mono mt-1">ID: {p.id}</p>
                    </div>

                    <div className="mt-6 pt-4 border-t border-gray-100 flex items-center justify-between text-xs font-bold text-primary group-hover:translate-x-1 transition-transform">
                      <span>Abrir Assets Workspace</span>
                      <ArrowRight className="w-4 h-4" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'dashboard' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 max-w-[1700px] mx-auto h-full">
              
              {/* Left Side: Unified 3D BIM Viewer (6 Cols) */}
              <div className="lg:col-span-6 bg-slate-950 rounded-2xl border border-gray-300 shadow-md overflow-hidden flex flex-col min-h-[500px] relative">
                <div className="p-3 bg-slate-900 text-white flex justify-between items-center z-10 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-blue-400" />
                    <span className="font-bold text-xs">Modelo 3D - Coloreado por Estatus</span>
                  </div>
                  <button onClick={() => setActiveTab('model')} className="text-[10px] bg-slate-800 hover:bg-slate-700 px-2 py-1 rounded font-bold text-slate-300">
                    Pantalla Completa
                  </button>
                </div>

                <div className="flex-1 relative w-full min-h-[450px] overflow-hidden rounded-b-xl">
                  <APSViewer urn={modelUrn} />

                  {/* Inspector overlay */}
                  <div className="absolute right-3 top-3 bg-white/95 backdrop-blur border border-gray-200 p-3 rounded-xl shadow-xl w-60 z-20 text-xs">
                    <p className="font-bold text-[11px] text-gray-800 border-b pb-1 mb-2">Inspector 3D</p>
                    <div className="space-y-1.5 text-[11px]">
                      <p className="text-gray-500 font-mono">001457448-0001-00012</p>
                      <p className="font-bold text-gray-800">Marca: J3S</p>
                      <p className="text-gray-600">Zona: CND ZONA 1</p>
                      <select 
                        defaultValue="Montado" 
                        onChange={(e) => handleUpdateAssetStatus("001457448-0001-00012", e.target.value)}
                        className="w-full mt-1 border-gray-300 rounded text-[11px] font-bold py-1"
                      >
                        {Object.keys(statusWeights).map(st => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Side: Charts & Gauges Stack (6 Cols) */}
              <div className="lg:col-span-6 space-y-6 flex flex-col">
                
                {/* Elementos por Status Bar Chart */}
                <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm">
                  <h3 className="text-xs font-bold text-gray-800 mb-3">Elementos por Status</h3>
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart layout="vertical" data={statusDistribution} margin={{ top: 5, right: 30, left: 10, bottom: 5 }}>
                        <XAxis type="number" tick={{ fontSize: 10 }} />
                        <YAxis dataKey="name" type="category" width={110} tick={{ fontSize: 10, fontWeight: 600 }} />
                        <Tooltip formatter={(val: any) => [`${val.toLocaleString()} elementos`, 'Cantidad']} />
                        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                          {statusDistribution.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Bottom Charts Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 flex-1">
                  
                  {/* Status Pie Chart */}
                  <div className="bg-white p-4 rounded-2xl border border-gray-200 shadow-sm flex flex-col items-center justify-center">
                    <h3 className="text-xs font-bold text-gray-800 mb-2 w-full text-left">Status Distribution</h3>
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie data={statusDistribution} dataKey="count" nameKey="name" cx="50%" cy="50%" innerRadius={35} outerRadius={65} label={({ percent }) => `${(percent * 100).toFixed(0)}%`}>
                            {statusDistribution.map((entry, index) => (
                              <Cell key={`pie-${index}`} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Custom Smooth SVG Arc Gauge for Progress */}
                  <div className="bg-white p-5 rounded-2xl border border-gray-200 shadow-sm flex flex-col items-center justify-center text-center">
                    <h3 className="text-xs font-bold text-gray-800 mb-2 w-full text-left">Progreso Ponderado</h3>
                    <div className="flex-1 flex flex-col items-center justify-center py-2">
                      <div className="relative w-44 h-24 flex items-center justify-center">
                        <svg className="w-44 h-24 overflow-visible" viewBox="0 0 100 50">
                          <path d="M 10 50 A 40 40 0 0 1 90 50" fill="none" stroke="#E2E8F0" strokeWidth="12" strokeLinecap="round" />
                          <path 
                            d="M 10 50 A 40 40 0 0 1 90 50" 
                            fill="none" 
                            stroke="#3860B2" 
                            strokeWidth="12" 
                            strokeLinecap="round" 
                            strokeDasharray="125.6" 
                            strokeDashoffset={125.6 * (1 - totalWeightedProgress)} 
                            className="transition-all duration-700 ease-out"
                          />
                        </svg>
                      </div>
                      <div className="mt-2">
                        <p className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">PROGRESS SCORE</p>
                        <p className="text-3xl font-extrabold text-gray-800">{totalWeightedProgress.toFixed(2)}</p>
                        <p className="text-xs text-emerald-600 font-bold mt-0.5">{(totalWeightedProgress * 100).toFixed(1)}% Completo</p>
                      </div>
                    </div>
                  </div>

                </div>
              </div>

            </div>
          )}

          {activeTab === 'model' && (
            <div className="h-full w-full bg-slate-950 rounded-2xl border border-slate-800 overflow-hidden relative flex flex-col min-h-[700px]">
              {/* Clean minimal top toolbar */}
              <div className="p-3 bg-slate-900/90 backdrop-blur text-white flex flex-wrap justify-between items-center z-10 border-b border-slate-800 gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
                    <Globe className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-xs text-white">
                      {selectedProjectName}
                    </h3>
                    <p className="text-[10px] text-slate-400 font-mono">
                      Modelo Activo: <span className="text-blue-300 font-semibold">{modelFileName}</span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setActiveTab('config')}
                    className="flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 px-3 py-1.5 rounded-lg font-medium transition"
                  >
                    <Folder className="w-3.5 h-3.5 text-amber-400" />
                    <span>Seleccionar Modelo / ACC</span>
                  </button>
                  <button
                    onClick={() => setActiveTab('proyectos')}
                    className="flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 px-3 py-1.5 rounded-lg font-medium transition"
                  >
                    <Building className="w-3.5 h-3.5 text-blue-400" />
                    <span>Cambiar Proyecto</span>
                  </button>
                </div>
              </div>

              {/* Pure Autodesk APS 3D Viewer Container */}
              <div className="flex-1 relative w-full h-full min-h-[650px] bg-slate-950 overflow-hidden">
                <APSViewer urn={modelUrn} />
              </div>
            </div>
          )}

          {activeTab === 'table' && (
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden flex flex-col h-full max-w-7xl mx-auto">
              <div className="p-4 bg-gray-50 border-b border-gray-200 flex justify-between items-center">
                <span className="font-bold text-gray-800 text-sm">Tabla de Elementos ({totalAssetsCount.toLocaleString()})</span>
                <span className="text-xs text-gray-500 font-medium">Actualiza el estatus individual de cada elemento</span>
              </div>
              <div className="flex-1 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-100 border-b text-gray-600 font-bold uppercase tracking-wider sticky top-0">
                    <tr>
                      <th className="p-3">ID Elemento</th>
                      <th className="p-3">Marca</th>
                      <th className="p-3">Fase</th>
                      <th className="p-3">Categoría</th>
                      <th className="p-3">Código SAP</th>
                      <th className="p-3">Barcode / QR Code</th>
                      <th className="p-3">Estatus</th>
                      <th className="p-3 text-center">% Completado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredAssets.slice(0, 100).map(a => {
                      const weightInfo = statusWeights[a.statusName || 'Creado (Default)'] || { weight: 0.0, color: '#EA580C' };
                      return (
                        <tr key={a.id} className="hover:bg-blue-50/50 transition">
                          <td className="p-3 font-mono font-medium text-gray-800">{a.id}</td>
                          <td className="p-3 font-bold text-gray-800">{a.marca || 'CL1'}</td>
                          <td className="p-3 text-gray-600 font-medium">{a.fase || a.zone || 'F06'}</td>
                          <td className="p-3 text-gray-600 font-medium">{a.categoryName || 'Angulo'}</td>
                          <td className="p-3 font-mono text-gray-700">{a.codigoSAP || '403097288'}</td>
                          <td className="p-3 font-mono text-xs text-blue-700 bg-blue-50/80 rounded px-2 py-0.5 inline-block my-2 font-bold border border-blue-200">
                            {a.barcode || a.id}
                          </td>
                          <td className="p-3">
                            <select 
                              value={a.statusName || 'Creado (Default)'} 
                              onChange={(e) => handleUpdateAssetStatus(a.id, e.target.value)}
                              className="text-xs border-gray-300 rounded-md font-bold text-gray-800 py-1"
                              style={{ borderLeftColor: weightInfo.color, borderLeftWidth: '4px' }}
                            >
                              {Object.keys(statusWeights).map(st => (
                                <option key={st} value={st}>{st}</option>
                              ))}
                            </select>
                          </td>
                          <td className="p-3 text-center font-bold text-gray-700">
                            {(weightInfo.weight * 100).toFixed(0)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'config' && (
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 max-w-4xl mx-auto space-y-6">
              <div className="border-b pb-4 flex justify-between items-center">
                <div>
                  <h3 className="text-lg font-bold text-gray-800">Configuración de Proyecto</h3>
                  <p className="text-xs text-gray-500 mt-1">Configura el modelo 3D activo y las ponderaciones (% de avance) por estatus para este proyecto.</p>
                </div>
                <button onClick={handleSaveConfig} className="bg-primary text-white hover:bg-primary/90 font-bold text-xs px-4 py-2 rounded-lg flex items-center gap-2 shadow-sm">
                  <Save className="w-4 h-4" /> Guardar Configuración
                </button>
              </div>

              {/* ACC Folder & Model Browser */}
              <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200/80 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-blue-100/80 text-blue-700 flex items-center justify-center font-bold">
                      <FolderKanban className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-bold text-xs text-gray-900">Explorador de Carpetas y Modelos 3D (ACC Docs)</h4>
                      <p className="text-[11px] text-gray-500">Navega por las carpetas del proyecto en ACC para seleccionar el modelo 3D activo.</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-lg flex items-center gap-1.5 shadow-sm">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Modelo Activo: {modelFileName}
                    </span>
                  </div>
                </div>

                {/* Breadcrumbs Navigation */}
                <div className="flex items-center gap-1 text-xs bg-white px-3 py-2 rounded-xl border border-gray-200 overflow-x-auto shadow-sm">
                  {(Array.isArray(folderBreadcrumbs) ? folderBreadcrumbs : []).map((crumb, idx) => (
                    <React.Fragment key={crumb.id + idx}>
                      {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-gray-400 shrink-0" />}
                      <button
                        onClick={() => navigateBreadcrumb(idx)}
                        className={`font-bold hover:underline transition px-1 py-0.5 rounded ${idx === folderBreadcrumbs.length - 1 ? 'text-primary bg-blue-50' : 'text-gray-600 hover:text-primary'}`}
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  ))}
                  {loadingFolderItems && <span className="ml-auto text-[10px] text-gray-400 font-bold animate-pulse">Cargando carpetas...</span>}
                </div>

                {/* Folder & Files List */}
                <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100 max-h-72 overflow-y-auto shadow-inner">
                  {(Array.isArray(currentFolderItems) ? currentFolderItems : []).length === 0 && !loadingFolderItems && (
                    <div className="p-6 text-center text-xs text-gray-400 font-medium">
                      No se encontraron elementos ni modelos 3D en esta carpeta.
                    </div>
                  )}

                  {(Array.isArray(currentFolderItems) ? currentFolderItems : []).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between p-3 hover:bg-slate-50/80 transition text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {item.type === 'folders' ? (
                          <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                        ) : item.isModel ? (
                          <Box className="w-4 h-4 text-blue-600 shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-gray-400 shrink-0" />
                        )}
                        <span className="font-semibold text-gray-800 truncate">{item.name}</span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.type === 'folders' ? (
                          <button
                            onClick={() => openSubFolder(item.id, item.name)}
                            className="flex items-center gap-1 text-[11px] font-bold text-primary hover:bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-100 transition"
                          >
                            Abrir Carpeta <ChevronRight className="w-3 h-3" />
                          </button>
                        ) : item.isModel ? (
                          <button
                            onClick={() => {
                              setModelUrn(item.urn);
                              setModelFileName(item.name);
                            }}
                            className={`flex items-center gap-1 text-[11px] font-bold px-3 py-1 rounded-lg transition ${
                              modelUrn === item.urn 
                                ? 'bg-emerald-600 text-white shadow-sm' 
                                : 'bg-primary text-white hover:bg-primary/90 shadow-sm'
                            }`}
                          >
                            {modelUrn === item.urn ? <CheckCircle2 className="w-3.5 h-3.5" /> : null}
                            <span>{modelUrn === item.urn ? 'Modelo Seleccionado' : 'Seleccionar este Modelo'}</span>
                          </button>
                        ) : (
                          <span className="text-[10px] text-gray-400 uppercase font-mono px-2 py-0.5 bg-gray-50 rounded border">{item.extension || 'Archivo'}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Manual Model URN / Base64 File ID / ACC URL Input Box */}
                <div className="pt-3 border-t border-slate-200/80 space-y-2">
                  <label className="font-bold text-xs text-gray-700 block">Pega la URL de Autodesk ACC Docs o el URN del modelo:</label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      placeholder="Pega la URL completa de ACC o el URN (ej: https://acc.autodesk.com/build/files/projects/...)"
                      value={modelUrn}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        if (val.startsWith('http://') || val.startsWith('https://')) {
                          try {
                            const urlObj = new URL(val);
                            const entityId = urlObj.searchParams.get('entityId') || urlObj.searchParams.get('urn');
                            if (entityId) {
                              setModelUrn(btoa(entityId).replace(/=/g, ''));
                              return;
                            }
                          } catch (err) {}
                        }
                        if (val.startsWith('urn:adsk')) {
                          try {
                            setModelUrn(btoa(val).replace(/=/g, ''));
                            return;
                          } catch (err) {}
                        }
                        setModelUrn(val);
                      }}
                      className="flex-1 text-xs border border-gray-300 rounded-lg px-3 py-2 font-mono text-gray-800 focus:outline-none focus:ring-2 focus:ring-primary/20 bg-white shadow-sm"
                    />
                    <input
                      type="text"
                      placeholder="Nombre del modelo (ej: MTY VPMA05 Estructura.rvt)"
                      value={modelFileName}
                      onChange={(e) => setModelFileName(e.target.value)}
                      className="w-full sm:w-64 text-xs border border-gray-300 rounded-lg px-3 py-2 font-bold text-gray-800 focus:outline-none focus:ring-2 focus:ring-primary/20 bg-white shadow-sm"
                    />
                  </div>
                  <p className="text-[10px] text-gray-400 font-medium">Puedes pegar directamente el enlace completo desde tu navegador en ACC Docs y el sistema extraerá automáticamente el URN del modelo.</p>
                </div>
              </div>

              <div className="space-y-4">
                {Object.entries(statusWeights).map(([stName, stData]) => (
                  <div key={stName} className="flex items-center justify-between p-3 bg-gray-50 rounded-xl border border-gray-200">
                    <div className="flex items-center gap-3">
                      <input type="color" value={stData.color} onChange={(e) => {
                        const newColor = e.target.value;
                        setStatusWeights(prev => ({ ...prev, [stName]: { ...prev[stName], color: newColor } }));
                      }} className="w-8 h-8 rounded border-none cursor-pointer" />
                      <span className="font-bold text-xs text-gray-800">{stName}</span>
                    </div>

                    <div className="flex items-center gap-3">
                      <label className="text-xs text-gray-500 font-medium">Ponderación (0.0 a 1.0):</label>
                      <input 
                        type="number" 
                        step="0.01" 
                        min="0" 
                        max="1" 
                        value={stData.weight} 
                        onChange={(e) => {
                          const val = parseFloat(e.target.value) || 0;
                          setStatusWeights(prev => ({ ...prev, [stName]: { ...prev[stName], weight: val } }));
                        }}
                        className="w-20 text-xs border-gray-300 rounded-lg font-mono font-bold text-center" 
                      />
                      <span className="text-xs font-bold text-gray-600 w-12">{(stData.weight * 100).toFixed(0)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

export default Assets;
