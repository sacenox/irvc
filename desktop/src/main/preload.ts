import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, DesktopSettings, ServerMenuEvent, WindowState } from "../shared/ipc";

const bridge: DesktopBridge = {
  getState: () => ipcRenderer.invoke("desktop:get-state"),
  saveServer: (input: string, label?: string) =>
    ipcRenderer.invoke("desktop:save-server", input, label),
  selectServer: (id: string) => ipcRenderer.invoke("desktop:select-server", id),
  renameServer: (id: string, label: string) =>
    ipcRenderer.invoke("desktop:rename-server", id, label),
  removeServer: (id: string) => ipcRenderer.invoke("desktop:remove-server", id),
  getServerFavicon: (serverId: string, force?: boolean) =>
    ipcRenderer.invoke("desktop:get-server-favicon", serverId, force),
  updateSettings: (patch: Partial<DesktopSettings>) =>
    ipcRenderer.invoke("desktop:update-settings", patch),
  setServerToken: (serverId: string, token: string | null) =>
    ipcRenderer.invoke("desktop:set-server-token", serverId, token),
  clearServerToken: (serverId: string) =>
    ipcRenderer.invoke("desktop:clear-server-token", serverId),
  openServerMenu: (serverId: string, isConnected: boolean) =>
    ipcRenderer.invoke("desktop:open-server-menu", serverId, isConnected),
  onServerMenuAction: (cb: (event: ServerMenuEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ServerMenuEvent) => {
      cb(payload);
    };
    ipcRenderer.on("desktop:server-menu-action", handler);
    return () => {
      ipcRenderer.removeListener("desktop:server-menu-action", handler);
    };
  },
  getWindowState: () => ipcRenderer.invoke("desktop:get-window-state"),
  onWindowStateChange: (cb: (state: WindowState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: WindowState) => {
      cb(state);
    };
    ipcRenderer.on("desktop:window-state", handler);
    return () => {
      ipcRenderer.removeListener("desktop:window-state", handler);
    };
  },
  minimizeWindow: () => ipcRenderer.invoke("desktop:minimize-window"),
  toggleMaximizeWindow: () => ipcRenderer.invoke("desktop:toggle-maximize-window"),
  closeWindow: () => ipcRenderer.invoke("desktop:close-window"),
  setWindowTitle: (title: string) => ipcRenderer.invoke("desktop:set-window-title", title),
  setWindowBackground: (color: string) =>
    ipcRenderer.invoke("desktop:set-window-background", color),
  setNativeTheme: (mode: "light" | "dark") => ipcRenderer.invoke("irvc:set-native-theme", mode),
  toggleDevTools: () => ipcRenderer.invoke("desktop:toggle-devtools"),
};

contextBridge.exposeInMainWorld("irvcDesktop", bridge);
