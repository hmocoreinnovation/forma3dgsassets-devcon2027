import AppCard from "../components/AppCard";
import { Cpu, Layers, Boxes } from "lucide-react";
import { useAuth } from "../hooks/useAuth";

const VisualizationHub = () => {
  const { permissions } = useAuth();

  const isAdmin =
    permissions?.role === "Admin" || permissions?.role === "VDC Admin";
  const isVdc = permissions?.role === "VDC";

  const has3DgsAccess =
    isAdmin ||
    Boolean(permissions?.threeDgs) ||
    Boolean(permissions?.["Visualizador 3DGS"]);

  const hasFormaSequenceAccess =
    isAdmin ||
    isVdc ||
    Boolean(permissions?.formaSequence) ||
    Boolean(permissions?.["Forma Sequence"]);

  const automations = [
    {
      title: "Visualizador 3DGS",
      description:
        "Visualización y gestión de nubes de puntos con Gaussian Splatting 3D interactivo, recorrido libre y galería de proyectos.",
      icon: Cpu,
      route: "/visualization/3dgs",
      gradient: "from-amber-500 to-yellow-500",
      available: has3DgsAccess,
      external: false,
    },
    {
      title: "Forma Sequence",
      description:
        "Secuencia constructiva 4D automatizada para cualquier modelo Revit (.RVT) en ACC: motor dual Forma Viewer (APS) y Three.js Studio, seis criterios de orden y filtro por categoría.",
      icon: Boxes,
      route: "/visualization/forma-sequence",
      gradient: "from-[#E65A28] to-[#254467]",
      available: hasFormaSequenceAccess,
      external: false,
    },
  ];

  return (
    <div className="max-w-7xl mx-auto px-6 py-12">
      {/* Title + subtitle */}
      <div className="text-center mb-12">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-orange-100 text-[#E65A28] text-xs font-extrabold uppercase tracking-wider mb-3">
          <Layers className="w-3.5 h-3.5" />
          Core Visualization Suite
        </div>
        <h2 className="text-4xl md:text-5xl font-bold text-primary mb-4">
          Visualization
        </h2>
        <p className="text-lg text-gray-700 max-w-3xl mx-auto">
          Centro de visualización tridimensional, captura de realidad Gaussian Splatting (3DGS) y secuencia constructiva de modelos BIM (.RVT) conectados con Autodesk Construction Cloud
        </p>
      </div>

      {/* Sub-cards grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 max-w-4xl mx-auto gap-6">
        {automations.map((automation) => (
          <div key={automation.title}>
            <AppCard
              title={automation.title}
              description={automation.description}
              icon={automation.icon}
              gradient={automation.gradient}
              route={automation.route}
              available={automation.available}
              external={automation.external}
            />
          </div>
        ))}
      </div>
    </div>
  );
};

export default VisualizationHub;

