import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  DesktopSettings,
  DesktopState,
  PersistedState,
  SavedServer,
  WindowBounds,
} from "../shared/ipc";

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function resolveConfigDir(defaultDir: string): string {
  const override = process.env.IRVC_DESKTOP_CONFIG_DIR?.trim();
  return override ? path.resolve(override) : defaultDir;
}

export function resolveStatePath(defaultDir: string): string {
  return path.join(resolveConfigDir(defaultDir), "state.json");
}

export function normalizeHexColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  const match = HEX_COLOR_RE.exec(trimmed);
  if (!match) return undefined;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

function emptyState(): PersistedState {
  return {
    servers: [],
    lastServerId: null,
    settings: { keepServersConnected: false },
  };
}

function cloneState(state: PersistedState): PersistedState {
  return {
    servers: state.servers.map((s) => ({ ...s })),
    lastServerId: state.lastServerId,
    settings: { ...state.settings },
    windowBounds: state.windowBounds ? { ...state.windowBounds } : undefined,
    windowBackgroundColor: state.windowBackgroundColor,
  };
}

function sanitizeBounds(raw: unknown): WindowBounds | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.width !== "number" ||
    typeof candidate.height !== "number" ||
    !Number.isFinite(candidate.width) ||
    !Number.isFinite(candidate.height) ||
    candidate.width < 200 ||
    candidate.height < 200
  ) {
    return undefined;
  }
  const bounds: WindowBounds = {
    width: Math.round(candidate.width),
    height: Math.round(candidate.height),
  };
  if (typeof candidate.x === "number" && Number.isFinite(candidate.x)) {
    bounds.x = Math.round(candidate.x);
  }
  if (typeof candidate.y === "number" && Number.isFinite(candidate.y)) {
    bounds.y = Math.round(candidate.y);
  }
  return bounds;
}

function parseState(raw: unknown): PersistedState {
  if (!raw || typeof raw !== "object") return emptyState();
  const obj = raw as Record<string, unknown>;
  const servers: SavedServer[] = [];
  const seenOrigins = new Set<string>();
  const seenIds = new Set<string>();

  if (Array.isArray(obj.servers)) {
    for (const item of obj.servers) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      if (
        typeof entry.id !== "string" ||
        !entry.id ||
        typeof entry.origin !== "string" ||
        !entry.origin ||
        typeof entry.label !== "string" ||
        !entry.label
      ) {
        continue;
      }
      if (seenOrigins.has(entry.origin) || seenIds.has(entry.id)) continue;
      seenOrigins.add(entry.origin);
      seenIds.add(entry.id);
      const addedAt =
        typeof entry.addedAt === "number" && Number.isFinite(entry.addedAt)
          ? entry.addedAt
          : Date.now();
      const lastUsedAt =
        typeof entry.lastUsedAt === "number" && Number.isFinite(entry.lastUsedAt)
          ? entry.lastUsedAt
          : addedAt;
      servers.push({
        id: entry.id,
        origin: entry.origin,
        label: entry.label,
        addedAt,
        lastUsedAt,
      });
    }
  }

  const lastServerId =
    typeof obj.lastServerId === "string" && seenIds.has(obj.lastServerId)
      ? obj.lastServerId
      : (servers[0]?.id ?? null);

  const rawSettings =
    obj.settings && typeof obj.settings === "object"
      ? (obj.settings as Record<string, unknown>)
      : {};
  const settings: DesktopSettings = {
    keepServersConnected: rawSettings.keepServersConnected === true,
  };

  return {
    servers,
    lastServerId,
    settings,
    windowBounds: sanitizeBounds(obj.windowBounds),
    windowBackgroundColor: normalizeHexColor(obj.windowBackgroundColor),
  };
}

export class DesktopStore {
  private readonly filePath: string;
  private state: PersistedState;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedState {
    let rawText: string;
    try {
      rawText = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return emptyState();
      }
      throw err;
    }
    const parsed: unknown = JSON.parse(rawText);
    return parseState(parsed);
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const serialized = JSON.stringify(this.state, null, 2) + "\n";
    fs.writeFileSync(tmpPath, serialized, "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  getState(): PersistedState {
    return cloneState(this.state);
  }

  getRendererState(): DesktopState {
    return {
      servers: this.state.servers.map((s) => ({ ...s })),
      lastServerId: this.state.lastServerId,
      settings: { ...this.state.settings },
    };
  }

  getServer(id: string): SavedServer | undefined {
    const found = this.state.servers.find((s) => s.id === id);
    if (!found) return undefined;
    return { ...found };
  }

  addOrTouchServer(origin: string, label?: string, defaultLabel?: string): SavedServer {
    const now = Date.now();
    const trimmedLabel = label?.trim() ?? "";
    const existing = this.state.servers.find((s) => s.origin === origin);

    if (existing) {
      existing.lastUsedAt = now;
      if (trimmedLabel) {
        existing.label = trimmedLabel;
      }
      this.state.lastServerId = existing.id;
      this.save();
      return { ...existing };
    }

    const created: SavedServer = {
      id: crypto.randomUUID(),
      origin,
      label: trimmedLabel || defaultLabel?.trim() || origin,
      addedAt: now,
      lastUsedAt: now,
    };
    this.state.servers.push(created);
    this.state.lastServerId = created.id;
    this.save();
    return { ...created };
  }

  renameServer(id: string, label: string): SavedServer | null {
    const trimmed = label.trim();
    if (!trimmed) return null;
    const server = this.state.servers.find((s) => s.id === id);
    if (!server) return null;
    server.label = trimmed;
    this.save();
    return { ...server };
  }

  removeServer(id: string): boolean {
    const index = this.state.servers.findIndex((s) => s.id === id);
    if (index === -1) return false;
    this.state.servers.splice(index, 1);
    if (this.state.lastServerId === id) {
      this.state.lastServerId = this.state.servers[0]?.id ?? null;
    }
    this.save();
    return true;
  }

  setLastServer(id: string | null): void {
    if (id !== null && !this.state.servers.some((s) => s.id === id)) {
      return;
    }
    if (this.state.lastServerId === id) {
      return;
    }
    this.state.lastServerId = id;
    if (id !== null) {
      const server = this.state.servers.find((s) => s.id === id);
      if (server) {
        server.lastUsedAt = Date.now();
      }
    }
    this.save();
  }

  updateSettings(patch: Partial<DesktopSettings>): DesktopSettings {
    if (typeof patch.keepServersConnected === "boolean") {
      this.state.settings.keepServersConnected = patch.keepServersConnected;
    }
    this.save();
    return { ...this.state.settings };
  }

  saveWindowBounds(bounds: WindowBounds): void {
    const clean = sanitizeBounds(bounds);
    if (!clean) return;
    this.state.windowBounds = clean;
    this.save();
  }

  saveWindowBackgroundColor(color: string): string | undefined {
    const clean = normalizeHexColor(color);
    if (!clean) return undefined;
    if (this.state.windowBackgroundColor === clean) return clean;
    this.state.windowBackgroundColor = clean;
    this.save();
    return clean;
  }
}
