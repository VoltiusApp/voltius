import type { PluginAPI, PluginManifest, PluginRegisterFn } from "@/plugins/api";
import manifestJson from "./manifest.json";
import { messages } from "./i18n";
import { DockerPanel } from "./components/DockerPanel";
import { initDockerRuntime } from "./runtime";
import { createMobileDockerScreen } from "./components/MobileDockerScreen";
import { createMobileDockerLogsScreen } from "./components/MobileDockerLogsScreen";
import { buildDockerMcpTools } from "./mcpTools";

export const manifest = manifestJson as PluginManifest;

export const register: PluginRegisterFn = (api: PluginAPI) => {
  api.i18n.register(messages);
  initDockerRuntime(api);
  const offPanel = api.ui.registerRightPanelSection({
    id: "docker",
    label: () => api.i18n.t("title"),
    icon: "lucide:container",
    component: DockerPanel,
    providesPanelSearch: true,
    order: 20,
  });
  const offMobile = api.ui.registerMobileScreen({
    id: "docker",
    kind: "docker",
    render: createMobileDockerScreen(api),
  });
  const offMobileLogs = api.ui.registerMobileScreen({
    id: "docker-logs",
    kind: "docker-logs",
    render: createMobileDockerLogsScreen(api),
  });
  const offMcp = api.mcp.registerTools(buildDockerMcpTools(api));
  return () => {
    offPanel();
    offMobile();
    offMobileLogs();
    offMcp();
  };
};
