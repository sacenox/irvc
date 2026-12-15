export interface ThemeTokens {
  bg: string;
  surface: string;
  raised: string;
  fg: string;
  muted: string;
  faint: string;
  line: string;
  accent: string;
  accentFg: string;
  danger: string;
}

export interface DesktopTheme {
  dark: boolean;
  tokens: ThemeTokens;
}

export interface SavedServer {
  id: string;
  origin: string;
  label: string;
  addedAt: number;
  lastUsedAt: number;
  theme?: DesktopTheme;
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
  lastTheme?: DesktopTheme;
}

export type ActivePanel =
  | { kind: "server"; serverId: string }
  | { kind: "connect" }
  | { kind: "settings"; renameServerId?: string };

export interface ServerLoadError {
  serverId: string;
  url: string;
  code: number;
  description: string;
}

export interface ServerViewSnapshot {
  id: string;
  origin: string;
  label: string;
  monogram: string;
  connected: boolean;
  unreadCount: number;
  loadError: ServerLoadError | null;
}

export interface DesktopSnapshot {
  servers: ServerViewSnapshot[];
  active: ActivePanel;
  settings: DesktopSettings;
  theme: DesktopTheme;
  activeError: ServerLoadError | null;
}

export type ConnectResult = { ok: true; serverId: string } | { ok: false; error: string };

export interface DesktopBridge {
  getState(): Promise<DesktopSnapshot>;
  onState(listener: (state: DesktopSnapshot) => void): () => void;
  connectServer(input: string, label?: string): Promise<ConnectResult>;
  selectServer(serverId: string): Promise<void>;
  openConnect(): Promise<void>;
  openSettings(): Promise<void>;
  renameServer(serverId: string, label: string): Promise<void>;
  removeServer(serverId: string): Promise<void>;
  clearServerSession(serverId: string): Promise<void>;
  reloadServer(serverId: string): Promise<void>;
  disconnectServer(serverId: string): Promise<void>;
  openServerMenu(serverId: string): Promise<void>;
  updateSettings(patch: Partial<DesktopSettings>): Promise<void>;
  retryActiveServer(): Promise<void>;
}

declare global {
  interface Window {
    irvcDesktop: DesktopBridge;
  }
}
