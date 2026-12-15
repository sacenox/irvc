import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, DesktopSettings, DesktopSnapshot } from "../shared/ipc";

const bridge: DesktopBridge = {
  getState: () => ipcRenderer.invoke("desktop:get-state"),
  onState: (listener: (state: DesktopSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopSnapshot) => {
      listener(state);
    };
    ipcRenderer.on("desktop:state", handler);
    return () => {
      ipcRenderer.removeListener("desktop:state", handler);
    };
  },
  connectServer: (input: string, label?: string) =>
    ipcRenderer.invoke("desktop:connect-server", input, label),
  selectServer: (serverId: string) => ipcRenderer.invoke("desktop:select-server", serverId),
  openConnect: () => ipcRenderer.invoke("desktop:open-connect"),
  openSettings: () => ipcRenderer.invoke("desktop:open-settings"),
  renameServer: (serverId: string, label: string) =>
    ipcRenderer.invoke("desktop:rename-server", serverId, label),
  removeServer: (serverId: string) => ipcRenderer.invoke("desktop:remove-server", serverId),
  clearServerSession: (serverId: string) =>
    ipcRenderer.invoke("desktop:clear-server-session", serverId),
  reloadServer: (serverId: string) => ipcRenderer.invoke("desktop:reload-server", serverId),
  disconnectServer: (serverId: string) => ipcRenderer.invoke("desktop:disconnect-server", serverId),
  openServerMenu: (serverId: string) => ipcRenderer.invoke("desktop:open-server-menu", serverId),
  updateSettings: (patch: Partial<DesktopSettings>) =>
    ipcRenderer.invoke("desktop:update-settings", patch),
  retryActiveServer: () => ipcRenderer.invoke("desktop:retry-active-server"),
};

contextBridge.exposeInMainWorld("irvcDesktop", bridge);
