import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveConfigDir } from "./store";

export interface StoredToken {
  value: string;
  encrypted: boolean;
}

export interface TokenCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface WebRequestDetailsLike {
  url: string;
  requestHeaders: Record<string, string>;
}

export interface WebRequestResponseLike {
  cancel?: boolean;
  requestHeaders?: Record<string, string>;
}

export interface WebRequestSessionLike {
  webRequest: {
    onBeforeSendHeaders(
      listener: (
        details: WebRequestDetailsLike,
        callback: (response: WebRequestResponseLike) => void,
      ) => void,
    ): void;
  };
}

export function resolveTokensPath(defaultDir: string): string {
  return path.join(resolveConfigDir(defaultDir), "tokens.json");
}

export function normalizeRequestOrigin(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  let scheme: string;
  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    scheme = "http:";
  } else if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    scheme = "https:";
  } else {
    return null;
  }

  if (!parsed.hostname || parsed.origin === "null") {
    return null;
  }

  return `${scheme}//${parsed.host}`;
}

export class AuthBridge {
  private readonly filePath: string;
  private readonly tokenCrypto: TokenCrypto;
  private readonly tokensByServerId = new Map<string, string>();
  private readonly originByServerId = new Map<string, string>();
  private readonly tokenByOrigin = new Map<string, string>();

  constructor(filePath: string, tokenCrypto: TokenCrypto) {
    this.filePath = filePath;
    this.tokenCrypto = tokenCrypto;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    let rawText: string;
    try {
      rawText = fs.readFileSync(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }

    const canDecrypt = this.tokenCrypto.isEncryptionAvailable();
    for (const [serverId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!serverId || !entry || typeof entry !== "object") continue;
      const record = entry as Partial<StoredToken>;
      if (typeof record.value !== "string" || !record.value) continue;
      if (typeof record.encrypted !== "boolean") continue;

      if (record.encrypted) {
        if (!canDecrypt) continue;
        try {
          const plain = this.tokenCrypto.decryptString(Buffer.from(record.value, "base64"));
          if (plain) {
            this.tokensByServerId.set(serverId, plain);
          }
        } catch {
          continue;
        }
      } else {
        this.tokensByServerId.set(serverId, record.value);
      }
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });

    const useEncryption = this.tokenCrypto.isEncryptionAvailable();
    const payload: Record<string, StoredToken> = {};

    for (const [serverId, plain] of this.tokensByServerId) {
      if (useEncryption) {
        payload[serverId] = {
          value: this.tokenCrypto.encryptString(plain).toString("base64"),
          encrypted: true,
        };
      } else {
        payload[serverId] = {
          value: plain,
          encrypted: false,
        };
      }
    }

    const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const serialized = JSON.stringify(payload, null, 2) + "\n";
    fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(tmpPath, 0o600);
    fs.renameSync(tmpPath, this.filePath);
  }

  private rebuildOriginMap(): void {
    this.tokenByOrigin.clear();
    for (const [serverId, origin] of this.originByServerId) {
      const token = this.tokensByServerId.get(serverId);
      if (token) {
        this.tokenByOrigin.set(origin, token);
      }
    }
  }

  syncServers(servers: ReadonlyArray<{ id: string; origin: string }>): void {
    this.originByServerId.clear();
    for (const server of servers) {
      const origin = normalizeRequestOrigin(server.origin);
      if (origin) {
        this.originByServerId.set(server.id, origin);
      }
    }
    this.rebuildOriginMap();
  }

  setToken(serverId: string, origin: string, token: string | null): void {
    const normalized = normalizeRequestOrigin(origin);
    if (normalized) {
      this.originByServerId.set(serverId, normalized);
    }

    const trimmed = token?.trim() ?? "";
    if (!trimmed) {
      this.tokensByServerId.delete(serverId);
    } else {
      this.tokensByServerId.set(serverId, trimmed);
    }

    this.rebuildOriginMap();
    this.save();
  }

  clearToken(serverId: string): void {
    const hadToken = this.tokensByServerId.delete(serverId);
    this.rebuildOriginMap();
    if (hadToken) {
      this.save();
    }
  }

  hasToken(serverId: string): boolean {
    return this.tokensByServerId.has(serverId);
  }

  tokenForUrl(url: string): string | null {
    const origin = normalizeRequestOrigin(url);
    if (!origin) return null;
    return this.tokenByOrigin.get(origin) ?? null;
  }

  applyRequestHeaders(
    url: string,
    requestHeaders: Record<string, string>,
  ): Record<string, string> | null {
    const token = this.tokenForUrl(url);
    if (!token) {
      return null;
    }

    const requestHeadersOut: Record<string, string> = {};
    for (const [key, value] of Object.entries(requestHeaders)) {
      if (key.toLowerCase() !== "authorization") {
        requestHeadersOut[key] = value;
      }
    }
    requestHeadersOut.Authorization = `Bearer ${token}`;
    return requestHeadersOut;
  }

  installWebRequestHook(ses: WebRequestSessionLike): void {
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = this.applyRequestHeaders(details.url, details.requestHeaders);
      callback(requestHeaders ? { requestHeaders } : {});
    });
  }
}
