export interface SavedServer {
  id: string;
  origin: string;
  label: string;
  addedAt: number;
  lastUsedAt: number;
}

export interface DesktopSettings {
  keepServersConnected: boolean;
}

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

export interface PersistedState {
  servers: SavedServer[];
  lastServerId: string | null;
  settings: DesktopSettings;
  windowBounds?: WindowBounds;
  windowBackgroundColor?: string;
}

export interface DesktopState {
  servers: SavedServer[];
  lastServerId: string | null;
  settings: DesktopSettings;
}

export type SaveServerResult =
  | {
      ok: true;
      server: SavedServer;
      inviteToken: string | null;
      state: DesktopState;
    }
  | {
      ok: false;
      error: string;
    };

export type ServerMenuAction = "reload" | "copy-url" | "rename" | "disconnect" | "remove";

export interface ServerMenuEvent {
  serverId: string;
  action: ServerMenuAction;
}

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  showControls: boolean;
}

export interface DesktopBridge {
  getState: () => Promise<DesktopState>;
  saveServer: (input: string, label?: string) => Promise<SaveServerResult>;
  selectServer: (id: string) => Promise<DesktopState>;
  renameServer: (id: string, label: string) => Promise<DesktopState>;
  removeServer: (id: string) => Promise<DesktopState>;
  getServerFavicon: (serverId: string, force?: boolean) => Promise<string | null>;
  updateSettings: (patch: Partial<DesktopSettings>) => Promise<DesktopState>;
  setServerToken: (serverId: string, token: string | null) => Promise<void>;
  clearServerToken: (serverId: string) => Promise<void>;
  openServerMenu: (serverId: string, isConnected: boolean) => Promise<void>;
  onServerMenuAction: (cb: (event: ServerMenuEvent) => void) => () => void;
  getWindowState: () => Promise<WindowState>;
  onWindowStateChange: (cb: (state: WindowState) => void) => () => void;
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  setWindowTitle: (title: string) => Promise<void>;
  setWindowBackground: (color: string) => Promise<void>;
  setNativeTheme: (mode: "light" | "dark") => Promise<void>;
  toggleDevTools: () => Promise<void>;
}

declare global {
  interface Window {
    irvcDesktop: DesktopBridge;
  }
}
