import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { Button, Field, IconButton, TextInput } from "@irvc/ui";
import { parseServerInput } from "../main/server-url";
import type { DesktopState, SavedServer } from "../shared/ipc";
import ServerAvatar from "./ServerAvatar";

const PROBE_TIMEOUT_MS = 5000;

async function probeServer(origin: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${origin}/api/v1/info`, {
      method: "GET",
      credentials: "omit",
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return {
        ok: false,
        error: `Connection to ${origin} timed out. Make sure the server is reachable.`,
      };
    }
    return {
      ok: false,
      error: `Could not reach ${origin}. Check the URL and make sure the server is running.`,
    };
  } finally {
    window.clearTimeout(timer);
  }

  if (!res.ok) {
    return {
      ok: false,
      error: `${origin} did not respond as an irvc server (HTTP ${res.status}).`,
    };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return {
      ok: false,
      error: `${origin} does not appear to be an irvc server.`,
    };
  }

  const version =
    data && typeof data === "object" && "apiVersion" in data
      ? (data as { apiVersion?: unknown }).apiVersion
      : undefined;

  if (typeof version !== "number") {
    return {
      ok: false,
      error: `${origin} does not appear to be an irvc server.`,
    };
  }

  if (version !== 1) {
    return {
      ok: false,
      error: `Unsupported irvc server API version (${version}). This desktop app requires API v1.`,
    };
  }

  return { ok: true };
}

export default function ConnectView({
  servers,
  faviconByServer,
  onConnected,
  onSelectServer,
  onRemoveServer,
}: {
  servers: SavedServer[];
  faviconByServer: Record<string, string | null>;
  onConnected: (server: SavedServer, inviteToken: string | null, nextState: DesktopState) => void;
  onSelectServer: (serverId: string) => void;
  onRemoveServer: (serverId: string) => void;
}) {
  const [urlInput, setUrlInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [error, setError] = useState("");
  const [connecting, setConnecting] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (connecting) return;

    const parsed = parseServerInput(urlInput);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }

    setError("");
    setConnecting(true);
    try {
      const probe = await probeServer(parsed.origin);
      if (!probe.ok) {
        setError(probe.error);
        return;
      }

      const saved = await window.irvcDesktop.saveServer(urlInput, labelInput.trim() || undefined);
      if (!saved.ok) {
        setError(saved.error);
        return;
      }

      setUrlInput("");
      setLabelInput("");
      onConnected(saved.server, saved.inviteToken, saved.state);
    } finally {
      setConnecting(false);
    }
  }

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-bg">
      <div className="grid min-h-full place-items-center p-6">
        <div className="w-full max-w-sm space-y-8">
          <div>
            <div className="mb-6 flex items-baseline gap-2">
              <span className="text-lg font-semibold text-accent">irvc</span>
              <h1 className="text-xs font-normal text-faint">connect to server</h1>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <Field label="server URL" hint="hostname, http(s) URL, or /join invite link">
                <TextInput
                  name="url"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (error) setError("");
                  }}
                  placeholder="chat.example.com"
                  autoFocus
                  autoComplete="url"
                  disabled={connecting}
                />
              </Field>

              <Field label="label (optional)">
                <TextInput
                  name="label"
                  value={labelInput}
                  onChange={(e) => {
                    setLabelInput(e.target.value);
                    if (error) setError("");
                  }}
                  placeholder="e.g. Friends"
                  disabled={connecting}
                />
              </Field>

              {error && <p className="px-0.5 text-xs text-danger">{error}</p>}

              <Button
                variant="primary"
                size="lg"
                type="submit"
                disabled={connecting}
                className="w-full"
              >
                {connecting ? "connecting…" : "connect"}
              </Button>
            </form>
          </div>

          {servers.length > 0 && (
            <section className="space-y-2">
              <h2 className="section-label px-0">saved servers</h2>
              <div className="divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
                {servers.map((server) => (
                  <div
                    key={server.id}
                    className="flex items-center gap-2 px-2.5 py-2 transition-colors hover:bg-raised"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectServer(server.id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm text-left"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-xs font-semibold text-fg">
                        <ServerAvatar
                          label={server.label}
                          favicon={faviconByServer[server.id]}
                          size="list"
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-fg">
                          {server.label}
                        </span>
                        <span className="block truncate font-mono text-xs text-faint">
                          {server.origin}
                        </span>
                      </span>
                    </button>
                    <IconButton
                      label={`remove ${server.label}`}
                      variant="ghost"
                      size="sm"
                      className="shrink-0 text-faint hover:text-danger"
                      onClick={() => onRemoveServer(server.id)}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </IconButton>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
