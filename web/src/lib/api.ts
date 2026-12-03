import type { CustomEmoji } from "./types";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error ?? "request failed");
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function gifs(query: string): Promise<{ url: string; preview: string }[]> {
  const { gifs } = await api<{ gifs: { url: string; preview: string }[] }>(
    `/gifs?q=${encodeURIComponent(query)}`,
  );
  return gifs;
}

export function upload(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<{ url: string }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (!onProgress || !e.lengthComputable || e.total <= 0) return;
      onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          onProgress?.(100);
          resolve(JSON.parse(xhr.responseText) as { url: string });
        } catch {
          reject(new Error("upload failed"));
        }
        return;
      }
      try {
        const body = JSON.parse(xhr.responseText) as { error?: string };
        reject(new Error(body.error ?? (xhr.statusText || "upload failed")));
      } catch {
        reject(new Error(xhr.statusText || "upload failed"));
      }
    };
    xhr.onerror = () => reject(new Error("upload failed"));
    xhr.onabort = () => reject(new Error("upload cancelled"));
    xhr.send(form);
  });
}

export async function fetchEmojis(): Promise<{ enabled: boolean; emojis: CustomEmoji[] }> {
  return api<{ enabled: boolean; emojis: CustomEmoji[] }>("/emojis");
}

export async function uploadEmoji(name: string, file: File): Promise<CustomEmoji> {
  const form = new FormData();
  form.append("name", name);
  form.append("file", file);
  const res = await fetch("/api/emojis", {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error ?? "emoji upload failed");
  }
  return res.json();
}

export async function deleteEmoji(name: string): Promise<void> {
  await api(`/emojis/${encodeURIComponent(name)}`, { method: "DELETE" });
}
