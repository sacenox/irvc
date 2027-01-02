import { createContext, useContext, type ReactNode } from "react";
import { uploadLimitMessage } from "./media";
import type { CustomEmoji, Gif, ServerInfo, User } from "./types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface UploadedFile {
  url: string;
}

export interface ServerClientOptions {
  serverId: string;
  origin: string;
  authMode: "cookie" | "bearer";
  onAuthToken?: (token: string | null) => Promise<void> | void;
  enableBuildReload?: boolean;
  enableDocumentTitle?: boolean;
  syncAppPrefs?: boolean;
}

export interface ServerClient {
  serverId: string;
  origin: string;
  authMode: "cookie" | "bearer";
  apiBase: string;
  enableBuildReload: boolean;
  enableDocumentTitle: boolean;
  syncAppPrefs: boolean;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
  gifs: (query: string) => Promise<Gif[]>;
  upload: (file: File, onProgress?: (percent: number) => void) => Promise<UploadedFile>;
  fetchEmojis: () => Promise<{ enabled: boolean; emojis: CustomEmoji[] }>;
  uploadEmoji: (name: string, file: File) => Promise<CustomEmoji>;
  deleteEmoji: (name: string) => Promise<void>;
  uploadAvatar: (file: Blob, filename?: string) => Promise<User>;
  deleteAvatar: () => Promise<User>;
  mediaUrl: (path: string) => string;
  wsUrl: () => string;
  inviteUrl: (token: string) => string;
  storageKey: (name: string) => string;
}

const absoluteUrlRe = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

export function createServerClient(options: ServerClientOptions): ServerClient {
  const origin = options.origin.replace(/\/+$/, "");
  const apiBase = `${origin}/api/v1`;
  const credentials: RequestCredentials = options.authMode === "cookie" ? "same-origin" : "omit";
  const enableBuildReload = options.enableBuildReload ?? false;
  const enableDocumentTitle = options.enableDocumentTitle ?? false;
  const syncAppPrefs = options.syncAppPrefs ?? false;

  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const method = (init?.method ?? "GET").toUpperCase();
    const isAuthExchange =
      options.authMode === "bearer" &&
      method === "POST" &&
      (path === "/login" ||
        path === "/claim" ||
        path === "/recover/code" ||
        path === "/recover/email/confirm");
    const isBearerLogout = options.authMode === "bearer" && method === "POST" && path === "/logout";

    const headers = new Headers(init?.headers);
    if (!headers.has("Content-Type") && !(init?.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }
    if (isAuthExchange) {
      headers.set("X-IRVC-Auth", "bearer");
    }

    let res: Response;
    try {
      res = await fetch(`${apiBase}${path}`, {
        ...init,
        credentials,
        headers,
      });
    } catch (err) {
      if (isBearerLogout) await options.onAuthToken?.(null);
      throw err;
    }

    if (!res.ok) {
      if (isBearerLogout) await options.onAuthToken?.(null);
      const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
        error?: string;
      };
      throw new ApiError(body.error ?? "request failed", res.status);
    }

    if (isBearerLogout) {
      await options.onAuthToken?.(null);
      return undefined as T;
    }

    if (res.status === 204) return undefined as T;
    const data = (await res.json()) as unknown;

    if (isAuthExchange && data && typeof data === "object" && "token" in data) {
      const { token, ...rest } = data as User & { token?: unknown };
      await options.onAuthToken?.(typeof token === "string" && token ? token : null);
      return rest as T;
    }

    return data as T;
  }

  async function gifs(query: string): Promise<Gif[]> {
    const res = await api<{ gifs: Gif[] }>(`/gifs?q=${encodeURIComponent(query)}`);
    return res.gifs;
  }

  let maxUploadPromise: Promise<number | null> | null = null;

  function fetchMaxUpload(): Promise<number | null> {
    if (!maxUploadPromise) {
      maxUploadPromise = api<ServerInfo>("/info")
        .then((info) =>
          typeof info.maxUpload === "number" && info.maxUpload > 0 ? info.maxUpload : null,
        )
        .catch(() => {
          maxUploadPromise = null;
          return null;
        });
    }
    return maxUploadPromise;
  }

  async function upload(file: File, onProgress?: (percent: number) => void): Promise<UploadedFile> {
    const maxUpload = await fetchMaxUpload();
    if (maxUpload !== null && file.size > maxUpload) {
      throw new ApiError(uploadLimitMessage(maxUpload), 413);
    }
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append("file", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${apiBase}/upload`);
      xhr.withCredentials = options.authMode === "cookie";
      xhr.upload.onprogress = (e) => {
        if (!onProgress || !e.lengthComputable || e.total <= 0) return;
        onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            onProgress?.(100);
            resolve(JSON.parse(xhr.responseText) as UploadedFile);
          } catch {
            reject(new ApiError("upload failed", xhr.status));
          }
          return;
        }
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string };
          reject(new ApiError(body.error ?? (xhr.statusText || "upload failed"), xhr.status));
        } catch {
          const fallback =
            xhr.status === 413
              ? maxUpload !== null
                ? uploadLimitMessage(maxUpload)
                : "file is too large"
              : xhr.statusText || "upload failed";
          reject(new ApiError(fallback, xhr.status));
        }
      };
      xhr.onerror = () => reject(new ApiError("upload failed", 0));
      xhr.onabort = () => reject(new ApiError("upload cancelled", 0));
      xhr.send(form);
    });
  }

  function fetchEmojis(): Promise<{ enabled: boolean; emojis: CustomEmoji[] }> {
    return api<{ enabled: boolean; emojis: CustomEmoji[] }>("/emojis");
  }

  async function uploadEmoji(name: string, file: File): Promise<CustomEmoji> {
    const form = new FormData();
    form.append("name", name);
    form.append("file", file);
    const res = await fetch(`${apiBase}/emojis`, {
      method: "POST",
      credentials,
      body: form,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
        error?: string;
      };
      throw new ApiError(body.error ?? "emoji upload failed", res.status);
    }
    return res.json() as Promise<CustomEmoji>;
  }

  async function deleteEmoji(name: string): Promise<void> {
    await api(`/emojis/${encodeURIComponent(name)}`, { method: "DELETE" });
  }

  async function uploadAvatar(file: Blob, filename = "avatar.png"): Promise<User> {
    const form = new FormData();
    form.append("file", file, filename);
    const res = await fetch(`${apiBase}/me/avatar`, {
      method: "PUT",
      credentials,
      body: form,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({ error: res.statusText }))) as {
        error?: string;
      };
      throw new ApiError(body.error ?? "avatar upload failed", res.status);
    }
    return res.json() as Promise<User>;
  }

  async function deleteAvatar(): Promise<User> {
    return api<User>("/me/avatar", { method: "DELETE" });
  }

  function mediaUrl(path: string): string {
    if (!path || absoluteUrlRe.test(path)) return path;
    if (origin !== "" && path.startsWith("/")) return `${origin}${path}`;
    return path;
  }

  function wsUrl(): string {
    if (origin) {
      const url = new URL(origin);
      const proto = url.protocol === "https:" ? "wss:" : "ws:";
      return `${proto}//${url.host}/api/v1/ws`;
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/api/v1/ws`;
  }

  function inviteUrl(token: string): string {
    const base = origin || window.location.origin;
    return `${base}/join?token=${encodeURIComponent(token)}`;
  }

  function storageKey(name: string): string {
    return options.serverId === "web" ? `irvc.${name}` : `irvc.${options.serverId}.${name}`;
  }

  return {
    serverId: options.serverId,
    origin,
    authMode: options.authMode,
    apiBase,
    enableBuildReload,
    enableDocumentTitle,
    syncAppPrefs,
    api,
    gifs,
    upload,
    fetchEmojis,
    uploadEmoji,
    deleteEmoji,
    uploadAvatar,
    deleteAvatar,
    mediaUrl,
    wsUrl,
    inviteUrl,
    storageKey,
  };
}

const ServerContext = createContext<ServerClient | null>(null);
const ServerActiveContext = createContext(true);

export function ServerProvider({
  client,
  active = true,
  children,
}: {
  client: ServerClient;
  active?: boolean;
  children: ReactNode;
}) {
  return (
    <ServerContext.Provider value={client}>
      <ServerActiveContext.Provider value={active}>{children}</ServerActiveContext.Provider>
    </ServerContext.Provider>
  );
}

export function useServer(): ServerClient {
  const client = useContext(ServerContext);
  if (!client) throw new Error("useServer must be used within a ServerProvider");
  return client;
}

export function useOptionalServer(): ServerClient | null {
  return useContext(ServerContext);
}

export function useServerActive(): boolean {
  return useContext(ServerActiveContext);
}
