import {
  BaseWindow,
  Menu,
  WebContentsView,
  clipboard,
  desktopCapturer,
  nativeTheme,
  session,
  shell,
} from "electron";
import type {
  ActivePanel,
  ConnectResult,
  DesktopSettings,
  DesktopSnapshot,
  DesktopTheme,
  SavedServer,
  ServerLoadError,
  ServerViewSnapshot,
} from "../shared/ipc";
import { SHELL_ORIGIN, shellUrl } from "./protocol";
import { parseServerInput, serverMonogram } from "./server-url";
import { DesktopStore } from "./store";
import {
  READ_THEME_SCRIPT,
  WAIT_THEME_CHANGE_SCRIPT,
  defaultTheme,
  parseSyncedTheme,
  themesEqual,
  toWindowBackgroundColor,
} from "./theme";

const RAIL_WIDTH = 56;
const UNREAD_TITLE_RE = /^\((\d+)\)/;

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "mediaKeySystem",
  "speaker-selection",
  "clipboard-sanitized-write",
  "fullscreen",
  "display-capture",
]);

interface ServerViewEntry {
  serverId: string;
  origin: string;
  view: WebContentsView;
  unreadCount: number;
  loadError: ServerLoadError | null;
  loadFailed: boolean;
  lastTargetUrl: string;
}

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

function parseUnreadCount(title: string): number {
  const match = UNREAD_TITLE_RE.exec(title);
  if (!match) return 0;
  const count = Number.parseInt(match[1], 10);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export class ViewManager {
  private readonly window: BaseWindow;
  private readonly store: DesktopStore;
  private readonly preloadPath: string;
  private readonly railView: WebContentsView;
  private readonly connectView: WebContentsView;
  private readonly settingsView: WebContentsView;
  private readonly errorView: WebContentsView;
  private readonly serverViews = new Map<string, ServerViewEntry>();
  private readonly configuredSessions = new Set<string>();
  private active: ActivePanel = { kind: "connect" };
  private currentTheme: DesktopTheme;
  private hasSyncedTheme: boolean;
  private themeWatchToken = 0;

  constructor(
    window: BaseWindow,
    store: DesktopStore,
    preloadPath: string,
    initialTheme: DesktopTheme,
    hasSyncedTheme: boolean,
  ) {
    this.window = window;
    this.store = store;
    this.preloadPath = preloadPath;
    this.currentTheme = initialTheme;
    this.hasSyncedTheme = hasSyncedTheme;

    this.railView = this.createShellView("rail.html");
    this.connectView = this.createShellView("connect.html");
    this.settingsView = this.createShellView("settings.html");
    this.errorView = this.createShellView("error.html");

    this.window.contentView.addChildView(this.railView);
    this.window.contentView.addChildView(this.connectView);
    this.window.contentView.addChildView(this.settingsView);
    this.window.contentView.addChildView(this.errorView);

    this.applyWindowBackground(this.currentTheme);
    this.layout();

    this.window.on("resize", () => this.layout());
    nativeTheme.on("updated", () => {
      if (this.hasSyncedTheme) return;
      const next = defaultTheme(nativeTheme.shouldUseDarkColors);
      if (themesEqual(this.currentTheme, next)) return;
      this.currentTheme = next;
      this.applyWindowBackground(next);
      this.broadcastState();
    });
  }

  init(): void {
    const state = this.store.getState();
    if (state.servers.length === 0) {
      this.openConnect();
      return;
    }

    const initialId =
      state.lastServerId && state.servers.some((s) => s.id === state.lastServerId)
        ? state.lastServerId
        : state.servers[0].id;

    if (state.settings.keepServersConnected) {
      for (const server of state.servers) {
        this.ensureServerView(server, server.origin);
      }
    }

    this.selectServer(initialId);
  }

  dispose(): void {
    this.stopThemeSync();
    for (const entry of this.serverViews.values()) {
      this.destroyServerEntry(entry);
    }
    this.serverViews.clear();
  }

  getSnapshot(): DesktopSnapshot {
    const state = this.store.getState();
    const servers: ServerViewSnapshot[] = state.servers.map((server) => {
      const entry = this.serverViews.get(server.id);
      return {
        id: server.id,
        origin: server.origin,
        label: server.label,
        monogram: serverMonogram(server.label),
        connected: entry !== undefined,
        unreadCount: entry?.unreadCount ?? 0,
        loadError: entry?.loadError ?? null,
      };
    });

    const activeError =
      this.active.kind === "server"
        ? (this.serverViews.get(this.active.serverId)?.loadError ?? null)
        : null;

    return {
      servers,
      active: this.active,
      settings: state.settings,
      theme: this.currentTheme,
      activeError,
    };
  }

  connectServer(rawInput: string, label?: string): ConnectResult {
    const parsed = parseServerInput(rawInput);
    if (!parsed.ok) {
      return parsed;
    }

    const saved = this.store.addOrTouchServer(parsed.origin, label, parsed.defaultLabel);
    this.selectServer(saved.id, parsed.targetUrl);
    return { ok: true, serverId: saved.id };
  }

  selectServer(serverId: string, targetUrl?: string): void {
    const server = this.store.getServer(serverId);
    if (!server) {
      return;
    }

    const state = this.store.getState();
    if (!state.settings.keepServersConnected) {
      for (const [id, entry] of this.serverViews) {
        if (id !== serverId) {
          this.destroyServerEntry(entry);
          this.serverViews.delete(id);
        }
      }
    }

    const existing = this.serverViews.get(serverId);
    const entry = this.ensureServerView(server, targetUrl ?? server.origin);
    if (existing && targetUrl && targetUrl !== existing.lastTargetUrl) {
      existing.loadError = null;
      existing.loadFailed = false;
      existing.lastTargetUrl = targetUrl;
      void existing.view.webContents.loadURL(targetUrl).catch(() => {});
    }

    this.store.setLastServer(serverId);
    this.active = { kind: "server", serverId };

    if (server.theme) {
      this.setCurrentTheme(server.theme);
    }

    this.updateVisibility();
    this.updateWindowTitle();
    this.broadcastState();

    if (!entry.loadError && !entry.view.webContents.isDestroyed()) {
      entry.view.webContents.focus();
      if (!entry.view.webContents.isLoadingMainFrame()) {
        this.startThemeSync(serverId);
      }
    }
  }

  openConnect(): void {
    this.stopThemeSync();
    this.active = { kind: "connect" };
    this.updateVisibility();
    this.updateWindowTitle();
    this.broadcastState();
    if (!this.connectView.webContents.isDestroyed()) {
      this.connectView.webContents.focus();
    }
  }

  openSettings(renameServerId?: string): void {
    this.stopThemeSync();
    this.active = renameServerId ? { kind: "settings", renameServerId } : { kind: "settings" };
    this.updateVisibility();
    this.updateWindowTitle();
    this.broadcastState();
    if (!this.settingsView.webContents.isDestroyed()) {
      this.settingsView.webContents.focus();
    }
  }

  renameServer(serverId: string, label: string): void {
    const updated = this.store.renameServer(serverId, label);
    if (!updated) return;
    if (this.active.kind === "settings" && this.active.renameServerId === serverId) {
      this.active = { kind: "settings" };
    }
    this.updateWindowTitle();
    this.broadcastState();
  }

  removeServer(serverId: string): void {
    const entry = this.serverViews.get(serverId);
    if (entry) {
      this.destroyServerEntry(entry);
      this.serverViews.delete(serverId);
    }

    if (!this.store.removeServer(serverId)) {
      return;
    }

    if (this.active.kind === "server" && this.active.serverId === serverId) {
      this.stopThemeSync();
      const remaining = this.store.getState();
      if (remaining.lastServerId) {
        this.selectServer(remaining.lastServerId);
        return;
      }
      this.openConnect();
      return;
    }

    this.updateWindowTitle();
    this.broadcastState();
  }

  async clearServerSession(serverId: string): Promise<void> {
    const server = this.store.getServer(serverId);
    if (!server) return;
    const ses = session.fromPartition(`persist:server-${server.id}`);
    await ses.clearStorageData();
    await ses.clearCache();

    const entry = this.serverViews.get(serverId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.loadError = null;
      entry.loadFailed = false;
      entry.unreadCount = 0;
      entry.lastTargetUrl = server.origin;
      void entry.view.webContents.loadURL(server.origin).catch(() => {});
      this.updateVisibility();
      this.updateWindowTitle();
      this.broadcastState();
    }
  }

  reloadServer(serverId: string): void {
    const server = this.store.getServer(serverId);
    if (!server) return;
    const entry = this.serverViews.get(serverId);
    if (!entry) {
      this.selectServer(serverId);
      return;
    }
    if (entry.view.webContents.isDestroyed()) return;

    const hadError = entry.loadError !== null;
    entry.loadError = null;
    entry.loadFailed = false;
    this.updateVisibility();
    this.broadcastState();

    if (hadError) {
      void entry.view.webContents.loadURL(entry.lastTargetUrl || server.origin).catch(() => {});
    } else {
      entry.view.webContents.reload();
    }
  }

  retryActiveServer(): void {
    if (this.active.kind !== "server") return;
    this.reloadServer(this.active.serverId);
  }

  disconnectServer(serverId: string): void {
    const entry = this.serverViews.get(serverId);
    if (!entry) return;

    this.destroyServerEntry(entry);
    this.serverViews.delete(serverId);

    if (this.active.kind === "server" && this.active.serverId === serverId) {
      this.openConnect();
      return;
    }

    this.broadcastState();
  }

  updateSettings(patch: Partial<DesktopSettings>): void {
    const settings = this.store.updateSettings(patch);
    const state = this.store.getState();

    if (settings.keepServersConnected) {
      for (const server of state.servers) {
        this.ensureServerView(server, server.origin);
      }
    } else {
      const keepId =
        this.active.kind === "server"
          ? this.active.serverId
          : state.lastServerId && this.serverViews.has(state.lastServerId)
            ? state.lastServerId
            : null;
      for (const [id, entry] of this.serverViews) {
        if (id !== keepId) {
          this.destroyServerEntry(entry);
          this.serverViews.delete(id);
        }
      }
    }

    this.updateVisibility();
    this.broadcastState();
  }

  openServerMenu(serverId: string): void {
    const server = this.store.getServer(serverId);
    if (!server) return;
    const connected = this.serverViews.has(serverId);

    const menu = Menu.buildFromTemplate([
      {
        label: "Reload",
        click: () => this.reloadServer(serverId),
      },
      {
        label: "Copy URL",
        click: () => clipboard.writeText(server.origin),
      },
      {
        label: "Rename",
        click: () => this.openSettings(serverId),
      },
      {
        label: "Disconnect",
        enabled: connected,
        click: () => this.disconnectServer(serverId),
      },
      { type: "separator" },
      {
        label: "Remove server",
        click: () => this.removeServer(serverId),
      },
    ]);

    menu.popup({ window: this.window });
  }

  private createShellView(fileName: string): WebContentsView {
    const view = new WebContentsView({
      webPreferences: {
        preload: this.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });
    wc.on("will-navigate", (event, url) => {
      if (normalizedOrigin(url) === SHELL_ORIGIN) return;
      event.preventDefault();
      if (isHttpUrl(url)) {
        void shell.openExternal(url);
      }
    });
    wc.on("did-finish-load", () => {
      this.sendStateTo(view);
    });
    this.attachShortcuts(wc);
    void wc.loadURL(shellUrl(fileName)).catch(() => {});
    return view;
  }

  private ensureServerView(server: SavedServer, targetUrl: string): ServerViewEntry {
    const existing = this.serverViews.get(server.id);
    if (existing) return existing;

    const partition = `persist:server-${server.id}`;
    const ses = session.fromPartition(partition);
    this.configureServerSession(partition, ses, server.origin);

    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
      },
    });

    const entry: ServerViewEntry = {
      serverId: server.id,
      origin: server.origin,
      view,
      unreadCount: 0,
      loadError: null,
      loadFailed: false,
      lastTargetUrl: targetUrl,
    };

    view.setBackgroundColor(
      toWindowBackgroundColor(
        (server.theme ?? this.currentTheme).tokens.bg,
        (server.theme ?? this.currentTheme).dark,
      ),
    );
    view.setVisible(false);
    this.window.contentView.addChildView(view);
    this.serverViews.set(server.id, entry);
    this.layoutView(view, this.contentBounds());

    const wc = view.webContents;
    this.attachShortcuts(wc);

    wc.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    wc.on("will-navigate", (event, url) => {
      if (normalizedOrigin(url) === server.origin) return;
      event.preventDefault();
      if (isHttpUrl(url)) {
        void shell.openExternal(url);
      }
    });

    wc.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame) return;
      if (!isInPlace) {
        entry.loadFailed = false;
      }
      if (normalizedOrigin(url) === server.origin) {
        entry.lastTargetUrl = url;
      }
    });

    wc.on("dom-ready", () => {
      if (entry.loadFailed || entry.loadError !== null) return;
      if (this.active.kind === "server" && this.active.serverId === server.id) {
        this.startThemeSync(server.id);
      }
    });

    wc.on("did-finish-load", () => {
      if (wc.isDestroyed() || entry.loadFailed) return;
      const loadedOrigin = normalizedOrigin(wc.getURL());
      if (loadedOrigin === server.origin) {
        if (entry.loadError !== null) {
          entry.loadError = null;
          this.updateVisibility();
          this.broadcastState();
        }
        if (this.active.kind === "server" && this.active.serverId === server.id) {
          this.startThemeSync(server.id);
        }
      }
    });

    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      entry.loadFailed = true;
      entry.loadError = {
        serverId: server.id,
        url: validatedURL || entry.lastTargetUrl || server.origin,
        code: errorCode,
        description: errorDescription || "Connection failed",
      };
      if (this.active.kind === "server" && this.active.serverId === server.id) {
        this.stopThemeSync();
      }
      this.updateVisibility();
      this.broadcastState();
    });

    wc.on("page-title-updated", (_event, title) => {
      const nextCount = parseUnreadCount(title);
      if (nextCount === entry.unreadCount) return;
      entry.unreadCount = nextCount;
      this.updateWindowTitle();
      this.broadcastState();
    });

    void wc.loadURL(targetUrl).catch(() => {});
    return entry;
  }

  private configureServerSession(
    partition: string,
    ses: Electron.Session,
    expectedOrigin: string,
  ): void {
    if (this.configuredSessions.has(partition)) return;
    this.configuredSessions.add(partition);

    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const origin = normalizedOrigin(details.requestingUrl || "");
      callback(origin === expectedOrigin && ALLOWED_PERMISSIONS.has(permission));
    });

    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      const origin = normalizedOrigin(requestingOrigin || "");
      return origin === expectedOrigin && ALLOWED_PERMISSIONS.has(permission);
    });

    ses.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
        const first = sources[0];
        if (first) {
          callback({ video: first });
        } else {
          callback(null);
        }
      } catch {
        callback(null);
      }
    });
  }

  private destroyServerEntry(entry: ServerViewEntry): void {
    try {
      this.window.contentView.removeChildView(entry.view);
    } catch {}
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.close();
    }
  }

  private attachShortcuts(wc: Electron.WebContents): void {
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const mod = input.control || input.meta;
      const lowerKey = input.key.toLowerCase();

      if (mod && !input.shift && !input.alt && input.key >= "1" && input.key <= "9") {
        const index = Number.parseInt(input.key, 10) - 1;
        const target = this.store.getState().servers[index];
        if (target) {
          event.preventDefault();
          this.selectServer(target.id);
        }
        return;
      }

      if (mod && input.shift && !input.alt && lowerKey === "n") {
        event.preventDefault();
        this.openConnect();
        return;
      }

      if (
        mod &&
        input.shift &&
        !input.alt &&
        (input.key === "," || input.key === "<" || input.code === "Comma")
      ) {
        event.preventDefault();
        this.openSettings();
        return;
      }

      if ((mod && !input.shift && !input.alt && lowerKey === "r") || input.key === "F5") {
        if (this.active.kind === "server") {
          event.preventDefault();
          this.reloadServer(this.active.serverId);
        }
        return;
      }

      if (mod && input.shift && !input.alt && lowerKey === "i") {
        event.preventDefault();
        this.toggleActiveDevTools();
      }
    });
  }

  private toggleActiveDevTools(): void {
    const view = this.activeRightView() ?? this.railView;
    const wc = view.webContents;
    if (wc.isDestroyed()) return;
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools();
    } else {
      wc.openDevTools({ mode: "detach" });
    }
  }

  private activeRightView(): WebContentsView | null {
    if (this.active.kind === "connect") return this.connectView;
    if (this.active.kind === "settings") return this.settingsView;
    const entry = this.serverViews.get(this.active.serverId);
    if (!entry) return this.connectView;
    return entry.loadError ? this.errorView : entry.view;
  }

  private contentBounds(): Electron.Rectangle {
    const [width, height] = this.window.getContentSize();
    return {
      x: RAIL_WIDTH,
      y: 0,
      width: Math.max(0, width - RAIL_WIDTH),
      height: Math.max(0, height),
    };
  }

  private layout(): void {
    const [width, height] = this.window.getContentSize();
    const content = {
      x: RAIL_WIDTH,
      y: 0,
      width: Math.max(0, width - RAIL_WIDTH),
      height: Math.max(0, height),
    };
    this.layoutView(this.railView, { x: 0, y: 0, width: RAIL_WIDTH, height: Math.max(0, height) });
    this.layoutView(this.connectView, content);
    this.layoutView(this.settingsView, content);
    this.layoutView(this.errorView, content);
    for (const entry of this.serverViews.values()) {
      this.layoutView(entry.view, content);
    }
  }

  private layoutView(view: WebContentsView, bounds: Electron.Rectangle): void {
    view.setBounds(bounds);
  }

  private updateVisibility(): void {
    const activeRight = this.activeRightView();
    this.connectView.setVisible(activeRight === this.connectView);
    this.settingsView.setVisible(activeRight === this.settingsView);
    this.errorView.setVisible(activeRight === this.errorView);
    for (const entry of this.serverViews.values()) {
      entry.view.setVisible(activeRight === entry.view);
    }
  }

  private updateWindowTitle(): void {
    if (this.active.kind === "connect") {
      this.window.setTitle("irvc - Connect");
      return;
    }
    if (this.active.kind === "settings") {
      this.window.setTitle("irvc - Settings");
      return;
    }
    const server = this.store.getServer(this.active.serverId);
    if (!server) {
      this.window.setTitle("irvc");
      return;
    }
    const unread = this.serverViews.get(server.id)?.unreadCount ?? 0;
    this.window.setTitle(
      unread > 0 ? `(${unread}) irvc - ${server.label}` : `irvc - ${server.label}`,
    );
  }

  private startThemeSync(serverId: string): void {
    this.themeWatchToken += 1;
    const token = this.themeWatchToken;
    void this.runThemeSyncLoop(serverId, token);
  }

  private stopThemeSync(): void {
    this.themeWatchToken += 1;
  }

  private async runThemeSyncLoop(serverId: string, token: number): Promise<void> {
    const readEntry = (): ServerViewEntry | null => {
      if (this.themeWatchToken !== token) return null;
      if (this.active.kind !== "server" || this.active.serverId !== serverId) return null;
      const entry = this.serverViews.get(serverId);
      if (!entry || entry.view.webContents.isDestroyed()) return null;
      return entry;
    };

    const initialEntry = readEntry();
    if (!initialEntry) return;

    try {
      const raw: unknown = await initialEntry.view.webContents.executeJavaScript(
        READ_THEME_SCRIPT,
        false,
      );
      if (this.themeWatchToken !== token) return;
      const parsed = parseSyncedTheme(raw);
      if (parsed) {
        this.applySyncedTheme(serverId, parsed);
      }
    } catch {
      return;
    }

    while (this.themeWatchToken === token) {
      const entry = readEntry();
      if (!entry) return;
      try {
        const raw: unknown = await entry.view.webContents.executeJavaScript(
          WAIT_THEME_CHANGE_SCRIPT,
          false,
        );
        if (this.themeWatchToken !== token || raw === null) return;
        const parsed = parseSyncedTheme(raw);
        if (parsed) {
          this.applySyncedTheme(serverId, parsed);
        }
      } catch {
        return;
      }
    }
  }

  private applySyncedTheme(serverId: string, theme: DesktopTheme): void {
    this.hasSyncedTheme = true;
    const changed = !themesEqual(this.currentTheme, theme);
    const saved = this.store.getServer(serverId);
    const serverThemeChanged = !saved?.theme || !themesEqual(saved.theme, theme);

    if (serverThemeChanged) {
      this.store.saveServerTheme(serverId, theme);
    }

    const entry = this.serverViews.get(serverId);
    if (entry) {
      entry.view.setBackgroundColor(toWindowBackgroundColor(theme.tokens.bg, theme.dark));
    }

    if (changed) {
      this.setCurrentTheme(theme);
      this.broadcastState();
    }
  }

  private setCurrentTheme(theme: DesktopTheme): void {
    this.currentTheme = theme;
    this.applyWindowBackground(theme);
  }

  private applyWindowBackground(theme: DesktopTheme): void {
    const bgHex = toWindowBackgroundColor(theme.tokens.bg, theme.dark);
    const surfaceHex = toWindowBackgroundColor(theme.tokens.surface, theme.dark);
    this.window.setBackgroundColor(bgHex);
    this.railView.setBackgroundColor(surfaceHex);
    this.connectView.setBackgroundColor(bgHex);
    this.settingsView.setBackgroundColor(bgHex);
    this.errorView.setBackgroundColor(bgHex);
  }

  private broadcastState(): void {
    const snapshot = this.getSnapshot();
    for (const view of [this.railView, this.connectView, this.settingsView, this.errorView]) {
      this.sendSnapshot(view, snapshot);
    }
  }

  private sendStateTo(view: WebContentsView): void {
    this.sendSnapshot(view, this.getSnapshot());
  }

  private sendSnapshot(view: WebContentsView, snapshot: DesktopSnapshot): void {
    if (view.webContents.isDestroyed()) return;
    view.webContents.send("desktop:state", snapshot);
  }
}
