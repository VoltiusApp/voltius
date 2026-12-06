import type { PluginAPI, PluginManifest, PluginRegisterFn } from "@/plugins/api";
import manifestJson from "./manifest.json";
import { messages } from "./i18n";
import { createKubernetesPanel } from "./components/KubernetesPanel";
import { createMobileKubernetesLogsScreen, createMobileKubernetesScreen } from "./components/MobileKubernetesScreen";

export const manifest = manifestJson as PluginManifest;

export const register: PluginRegisterFn = (api: PluginAPI) => {
  api.i18n.register(messages);
  const offPanel = api.ui.registerRightPanelSection({
    id: "kubernetes",
    label: () => api.i18n.t("title"),
    icon: "devicon-plain:kubernetes",
    component: createKubernetesPanel(api),
    order: 25,
  });
  const offMobile = api.ui.registerMobileScreen({
    id: "kubernetes",
    kind: "kubernetes",
    render: createMobileKubernetesScreen(api),
  });
  const offMobileLogs = api.ui.registerMobileScreen({
    id: "kubernetes-logs",
    kind: "kubernetes-logs",
    render: createMobileKubernetesLogsScreen(api),
  });
  return () => {
    offPanel();
    offMobile();
    offMobileLogs();
  };
};
