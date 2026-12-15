import fs from "node:fs";
import path from "node:path";
import { protocol } from "electron";

export const APP_SCHEME = "irvc-app";
export const APP_ORIGIN = `${APP_SCHEME}://app`;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function appUrl(fileName: string): string {
  return `${APP_ORIGIN}/${fileName}`;
}

export function handleAppProtocol(rendererDir: string): void {
  const root = path.resolve(rendererDir);
  const rootPrefix = root + path.sep;

  protocol.handle(APP_SCHEME, (request) => {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    if (parsed.hostname !== "app") {
      return new Response("Not Found", { status: 404 });
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const relative = decodedPath.replace(/^\/+/, "") || "index.html";
    const resolved = path.resolve(root, relative);
    if (!resolved.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }

    let data: Buffer;
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      data = fs.readFileSync(resolved);
    } catch {
      return new Response("Not Found", { status: 404 });
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: { "content-type": contentType },
    });
  });
}
