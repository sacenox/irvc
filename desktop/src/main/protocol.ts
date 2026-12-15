import fs from "node:fs";
import path from "node:path";
import { protocol } from "electron";

export const SHELL_SCHEME = "irvc-shell";
export const SHELL_ORIGIN = `${SHELL_SCHEME}://app`;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

export function registerShellScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SHELL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function shellUrl(fileName: string): string {
  return `${SHELL_ORIGIN}/${fileName}`;
}

export function handleShellProtocol(rendererDir: string): void {
  const root = path.resolve(rendererDir);
  const rootPrefix = root + path.sep;

  protocol.handle(SHELL_SCHEME, (request) => {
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

    const relative = decodedPath.replace(/^\/+/, "");
    const resolved = path.resolve(root, relative);
    if (!resolved.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }

    let data: Buffer;
    try {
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
