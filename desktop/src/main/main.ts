import path from "node:path";
import { BaseWindow, app, ipcMain, nativeTheme } from "electron";
import type { DesktopSettings } from "../shared/ipc";
import { SHELL_ORIGIN, handleShellProtocol, registerShellScheme } from "./protocol";
import { DesktopStore, resolveStatePath } from "./store";
import { defaultTheme, toWindowBackgroundColor } from "./theme";
import { ViewManager } from "./views";

registerShellScheme();
if (process.platform === "linux") {
  app.setDesktopName("irvc.desktop");
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BaseWindow | null = null;
let viewManager: ViewManager | null = null;
let boundsTimer: NodeJS.Timeout | null = null;

function createMainWindow(store: DesktopStore): void {
  const persisted = store.getState();
  const lastServer = persisted.lastServerId
    ? persisted.servers.find((s) => s.id === persisted.lastServerId)
    : undefined;
  const savedTheme = lastServer?.theme ?? persisted.lastTheme;
  const initialTheme = savedTheme ?? defaultTheme(nativeTheme.shouldUseDarkColors);

  const bounds = persisted.windowBounds;
  const win = new BaseWindow({
    width: bounds?.width ?? 1200,
    height: bounds?.height ?? 800,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 640,
    minHeight: 480,
    title: "irvc",
    icon: path.resolve(__dirname, "..", "assets", "icon.png"),
    backgroundColor: toWindowBackgroundColor(initialTheme.tokens.bg, initialTheme.dark),
    autoHideMenuBar: true,
  });

  const preloadPath = path.join(__dirname, "preload.js");
  const manager = new ViewManager(win, store, preloadPath, initialTheme, savedTheme !== undefined);
  mainWindow = win;
  viewManager = manager;

  const scheduleBoundsSave = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMaximized() || mainWindow.isMinimized()) return;
      store.saveWindowBounds(mainWindow.getBounds());
    }, 250);
  };

  win.on("resize", scheduleBoundsSave);
  win.on("move", scheduleBoundsSave);
  win.on("closed", () => {
    if (boundsTimer) {
      clearTimeout(boundsTimer);
      boundsTimer = null;
    }
    manager.dispose();
    mainWindow = null;
    viewManager = null;
  });

  manager.init();
}

function assertShellSender(event: Electron.IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url || event.sender.getURL();
  if (!url.startsWith(`${SHELL_ORIGIN}/`)) {
    throw new Error("Unauthorized IPC sender.");
  }
}

function registerIpc(): void {
  ipcMain.handle("desktop:get-state", (event) => {
    assertShellSender(event);
    if (!viewManager) {
      throw new Error("Desktop window is not initialized.");
    }
    return viewManager.getSnapshot();
  });

  ipcMain.handle("desktop:connect-server", (event, input: string, label?: string) => {
    assertShellSender(event);
    if (!viewManager) {
      return { ok: false, error: "Desktop window is not initialized." };
    }
    return viewManager.connectServer(
      String(input ?? ""),
      typeof label === "string" ? label : undefined,
    );
  });

  ipcMain.handle("desktop:select-server", (event, serverId: string) => {
    assertShellSender(event);
    viewManager?.selectServer(String(serverId));
  });

  ipcMain.handle("desktop:open-connect", (event) => {
    assertShellSender(event);
    viewManager?.openConnect();
  });

  ipcMain.handle("desktop:open-settings", (event) => {
    assertShellSender(event);
    viewManager?.openSettings();
  });

  ipcMain.handle("desktop:rename-server", (event, serverId: string, label: string) => {
    assertShellSender(event);
    viewManager?.renameServer(String(serverId), String(label ?? ""));
  });

  ipcMain.handle("desktop:remove-server", (event, serverId: string) => {
    assertShellSender(event);
    viewManager?.removeServer(String(serverId));
  });

  ipcMain.handle("desktop:clear-server-session", async (event, serverId: string) => {
    assertShellSender(event);
    await viewManager?.clearServerSession(String(serverId));
  });

  ipcMain.handle("desktop:reload-server", (event, serverId: string) => {
    assertShellSender(event);
    viewManager?.reloadServer(String(serverId));
  });

  ipcMain.handle("desktop:disconnect-server", (event, serverId: string) => {
    assertShellSender(event);
    viewManager?.disconnectServer(String(serverId));
  });

  ipcMain.handle("desktop:open-server-menu", (event, serverId: string) => {
    assertShellSender(event);
    viewManager?.openServerMenu(String(serverId));
  });

  ipcMain.handle("desktop:update-settings", (event, patch: Partial<DesktopSettings>) => {
    assertShellSender(event);
    if (patch && typeof patch === "object") {
      viewManager?.updateSettings(patch);
    }
  });

  ipcMain.handle("desktop:retry-active-server", (event) => {
    assertShellSender(event);
    viewManager?.retryActiveServer();
  });
}

if (gotLock) {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  void app.whenReady().then(() => {
    const rendererDir = path.resolve(__dirname, "..", "renderer");
    handleShellProtocol(rendererDir);
    const store = new DesktopStore(resolveStatePath(app.getPath("userData")));
    registerIpc();
    createMainWindow(store);
  });
}
