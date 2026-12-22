import path from "node:path";
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  desktopCapturer,
  ipcMain,
  nativeTheme,
  net,
  safeStorage,
  session,
  shell,
} from "electron";
import type {
  DesktopSettings,
  SaveServerResult,
  ServerMenuAction,
  ServerMenuEvent,
  WindowState,
} from "../shared/ipc";
import { AuthBridge, resolveTokensPath } from "./auth-bridge";
import { installWebRequestHooks, isAllowedEmbedOrigin } from "./embed";
import { FaviconCache } from "./favicon";
import { APP_ORIGIN, appUrl, handleAppProtocol, registerAppScheme } from "./protocol";
import { parseServerInput } from "./server-url";
import { DesktopStore, resolveStatePath } from "./store";

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "mediaKeySystem",
  "speaker-selection",
  "clipboard-sanitized-write",
  "fullscreen",
  "display-capture",
]);

const EMBED_PERMISSIONS = new Set(["fullscreen"]);

registerAppScheme();
if (process.platform === "linux") {
  app.setDesktopName("irvc.desktop");
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let boundsTimer: NodeJS.Timeout | null = null;

function normalizedOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return "";
  }
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function assertAppSender(event: Electron.IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url || event.sender.getURL();
  if (!url.startsWith(`${APP_ORIGIN}/`)) {
    throw new Error("Unauthorized IPC sender.");
  }
}

function configureSessionPermissions(ses: Electron.Session): void {
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const origin = normalizedOrigin(details.requestingUrl || "");
    const allowed =
      (origin === APP_ORIGIN && ALLOWED_PERMISSIONS.has(permission)) ||
      (isAllowedEmbedOrigin(origin) && EMBED_PERMISSIONS.has(permission));
    callback(allowed);
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    const origin = normalizedOrigin(requestingOrigin || "");
    return (
      (origin === APP_ORIGIN && ALLOWED_PERMISSIONS.has(permission)) ||
      (isAllowedEmbedOrigin(origin) && EMBED_PERMISSIONS.has(permission))
    );
  });

  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
      const first = sources[0];
      if (first) {
        callback({ video: first });
      } else {
        callback({});
      }
    } catch {
      callback({});
    }
  });
}

function getWindowState(win: BrowserWindow | null): WindowState {
  const active = Boolean(win && !win.isDestroyed());
  return {
    maximized: active ? Boolean(win?.isMaximized()) : false,
    fullscreen: active ? Boolean(win?.isFullScreen()) : false,
    showControls: process.platform !== "darwin",
  };
}

function emitWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  win.webContents.send("desktop:window-state", getWindowState(win));
}

function createMainWindow(store: DesktopStore): void {
  const persisted = store.getState();
  const bounds = persisted.windowBounds;
  const fallbackBg = nativeTheme.shouldUseDarkColors ? "#0b0906" : "#f6efe2";
  const isDarwin = process.platform === "darwin";

  const win = new BrowserWindow({
    width: bounds?.width ?? 1200,
    height: bounds?.height ?? 800,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 640,
    minHeight: 480,
    title: "irvc",
    icon: path.resolve(__dirname, "..", "..", "assets", "icon.png"),
    backgroundColor: persisted.windowBackgroundColor ?? fallbackBg,
    autoHideMenuBar: true,
    ...(isDarwin
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: { x: 12, y: 10 },
        }
      : {
          frame: false,
        }),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow = win;

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (normalizedOrigin(url) === APP_ORIGIN) return;
    event.preventDefault();
    if (isHttpUrl(url)) {
      void shell.openExternal(url);
    }
  });

  const scheduleBoundsSave = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMaximized() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
      store.saveWindowBounds(mainWindow.getBounds());
    }, 250);
  };

  const syncWindowState = () => {
    emitWindowState(win);
  };

  win.on("resize", scheduleBoundsSave);
  win.on("move", scheduleBoundsSave);
  win.on("maximize", syncWindowState);
  win.on("unmaximize", syncWindowState);
  win.on("restore", syncWindowState);
  win.on("enter-full-screen", syncWindowState);
  win.on("leave-full-screen", syncWindowState);
  win.on("closed", () => {
    if (boundsTimer) {
      clearTimeout(boundsTimer);
      boundsTimer = null;
    }
    mainWindow = null;
  });

  void win.loadURL(appUrl("index.html"));
}

function emitServerMenuAction(serverId: string, action: ServerMenuAction): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const payload: ServerMenuEvent = { serverId, action };
  mainWindow.webContents.send("desktop:server-menu-action", payload);
}

function registerIpc(store: DesktopStore, authBridge: AuthBridge, favicons: FaviconCache): void {
  ipcMain.handle("desktop:get-state", (event) => {
    assertAppSender(event);
    return store.getRendererState();
  });

  ipcMain.handle(
    "desktop:save-server",
    (event, input: string, label?: string): SaveServerResult => {
      assertAppSender(event);
      const parsed = parseServerInput(String(input ?? ""));
      if (!parsed.ok) {
        return parsed;
      }
      const server = store.addOrTouchServer(
        parsed.origin,
        typeof label === "string" ? label : undefined,
        parsed.defaultLabel,
      );
      authBridge.syncServers(store.getState().servers);
      return {
        ok: true,
        server,
        inviteToken: parsed.inviteToken,
        state: store.getRendererState(),
      };
    },
  );

  ipcMain.handle("desktop:select-server", (event, id: string) => {
    assertAppSender(event);
    store.setLastServer(String(id));
    return store.getRendererState();
  });

  ipcMain.handle("desktop:rename-server", (event, id: string, label: string) => {
    assertAppSender(event);
    store.renameServer(String(id), String(label ?? ""));
    return store.getRendererState();
  });

  ipcMain.handle("desktop:remove-server", (event, id: string) => {
    assertAppSender(event);
    const serverId = String(id);
    const removed = store.getServer(serverId);
    store.removeServer(serverId);
    if (removed) {
      favicons.delete(removed.origin);
    }
    authBridge.clearToken(serverId);
    authBridge.syncServers(store.getState().servers);
    return store.getRendererState();
  });

  ipcMain.handle(
    "desktop:get-server-favicon",
    async (event, serverId: string, force?: boolean): Promise<string | null> => {
      assertAppSender(event);
      const server = store.getServer(String(serverId));
      if (!server) return null;
      return favicons.get(server.origin, Boolean(force));
    },
  );

  ipcMain.handle("desktop:update-settings", (event, patch: Partial<DesktopSettings>) => {
    assertAppSender(event);
    if (patch && typeof patch === "object") {
      store.updateSettings(patch);
    }
    return store.getRendererState();
  });

  ipcMain.handle("desktop:set-server-token", (event, serverId: string, token: string | null) => {
    assertAppSender(event);
    const server = store.getServer(String(serverId));
    if (!server) return;
    authBridge.setToken(server.id, server.origin, typeof token === "string" ? token : null);
  });

  ipcMain.handle("desktop:clear-server-token", (event, serverId: string) => {
    assertAppSender(event);
    authBridge.clearToken(String(serverId));
  });

  ipcMain.handle("desktop:open-server-menu", (event, serverId: string, isConnected: boolean) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const server = store.getServer(String(serverId));
    if (!server) return;

    const menu = Menu.buildFromTemplate([
      {
        label: "Reload",
        click: () => emitServerMenuAction(server.id, "reload"),
      },
      {
        label: "Copy URL",
        click: () => {
          clipboard.writeText(server.origin);
          emitServerMenuAction(server.id, "copy-url");
        },
      },
      {
        label: "Rename",
        click: () => emitServerMenuAction(server.id, "rename"),
      },
      {
        label: "Disconnect",
        enabled: Boolean(isConnected),
        click: () => emitServerMenuAction(server.id, "disconnect"),
      },
      { type: "separator" },
      {
        label: "Remove server",
        click: () => emitServerMenuAction(server.id, "remove"),
      },
    ]);

    menu.popup({ window: mainWindow });
  });

  ipcMain.handle("desktop:get-window-state", (event): WindowState => {
    assertAppSender(event);
    return getWindowState(mainWindow);
  });

  ipcMain.handle("desktop:minimize-window", (event) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.minimize();
  });

  ipcMain.handle("desktop:toggle-maximize-window", (event) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    } else if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.handle("desktop:close-window", (event) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.close();
  });

  ipcMain.handle("desktop:set-window-title", (event, title: string) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const nextTitle = typeof title === "string" && title.trim() ? title.trim() : "irvc";
    mainWindow.setTitle(nextTitle);
  });

  ipcMain.handle("desktop:set-window-background", (event, color: string) => {
    assertAppSender(event);
    const clean = store.saveWindowBackgroundColor(String(color ?? ""));
    if (clean && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(clean);
    }
  });

  ipcMain.handle("irvc:set-native-theme", (event, mode: unknown) => {
    assertAppSender(event);
    if (mode === "light" || mode === "dark") {
      nativeTheme.themeSource = mode;
    }
  });

  ipcMain.handle("desktop:toggle-devtools", (event) => {
    assertAppSender(event);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const wc = mainWindow.webContents;
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools();
    } else {
      wc.openDevTools({ mode: "detach" });
    }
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
    if (process.platform !== "darwin") {
      Menu.setApplicationMenu(null);
    }

    const rendererDir = path.resolve(__dirname, "..", "renderer");
    handleAppProtocol(rendererDir);

    const userDataDir = app.getPath("userData");
    const store = new DesktopStore(resolveStatePath(userDataDir));
    const authBridge = new AuthBridge(resolveTokensPath(userDataDir), safeStorage);
    const faviconFetch: typeof fetch = (input, init) => {
      if (typeof net?.fetch === "function") {
        const target =
          typeof input === "string" ? input : input instanceof URL ? input.href : input;
        return net.fetch(target, {
          ...init,
          bypassCustomProtocolHandlers: true,
        });
      }
      return fetch(input, init);
    };
    const favicons = new FaviconCache(faviconFetch);
    authBridge.syncServers(store.getState().servers);
    installWebRequestHooks(session.defaultSession, authBridge);
    configureSessionPermissions(session.defaultSession);

    registerIpc(store, authBridge, favicons);
    createMainWindow(store);
  });
}
