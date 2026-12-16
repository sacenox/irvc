import { useState, type FormEvent } from "react";
import { Settings } from "lucide-react";
import { Button, Section, SettingsView, TextInput, Toggle } from "@irvc/ui";
import type { DesktopSettings, SavedServer } from "../shared/ipc";
import ServerAvatar from "./ServerAvatar";

const SHORTCUTS: ReadonlyArray<{ action: string; keys: ReadonlyArray<string>; sep?: string }> = [
  { action: "switch to server 1 to 9", keys: ["Ctrl+1", "Ctrl+9"], sep: ".." },
  { action: "connect to server", keys: ["Ctrl+Shift+N"] },
  { action: "desktop settings", keys: ["Ctrl+,"] },
  { action: "reload active server", keys: ["Ctrl+R", "F5"], sep: "/" },
  { action: "return to active server", keys: ["Esc"] },
  { action: "toggle devtools", keys: ["Ctrl+Shift+I"] },
];

export default function DesktopSettingsView({
  active,
  settings,
  servers,
  faviconByServer,
  onClose,
  onUpdateSettings,
  onRenameServer,
  onSignOutServer,
  onRemoveServer,
}: {
  active: boolean;
  settings: DesktopSettings;
  servers: SavedServer[];
  faviconByServer: Record<string, string | null>;
  onClose?: () => void;
  onUpdateSettings: (patch: Partial<DesktopSettings>) => void;
  onRenameServer: (serverId: string, label: string) => Promise<void>;
  onSignOutServer: (serverId: string) => Promise<void>;
  onRemoveServer: (serverId: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [signingOutId, setSigningOutId] = useState<string | null>(null);

  function startRename(server: SavedServer) {
    setEditingId(server.id);
    setDraftLabel(server.label);
  }

  async function submitRename(e: FormEvent<HTMLFormElement>, serverId: string) {
    e.preventDefault();
    const trimmed = draftLabel.trim();
    if (!trimmed) return;
    setBusyId(serverId);
    try {
      await onRenameServer(serverId, trimmed);
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSignOut(serverId: string) {
    if (signingOutId) return;
    setSigningOutId(serverId);
    try {
      await onSignOutServer(serverId);
    } finally {
      setSigningOutId(null);
    }
  }

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-bg">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Settings className="size-4 shrink-0 text-muted" aria-hidden="true" />
          <h1 className="min-w-0 truncate text-sm font-medium text-fg">desktop settings</h1>
        </div>
        {onClose && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            title="close (Esc)"
            className="shrink-0"
          >
            close
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-xl space-y-8 px-5 py-6 md:px-6">
          <Section label="connections">
            <Toggle
              label="keep background servers connected"
              hint="when off, switching servers disconnects inactive ones to save memory and server resources. when on, all saved servers stay connected for instant switching and live unread badges."
              checked={settings.keepServersConnected}
              onChange={(checked) => onUpdateSettings({ keepServersConnected: checked })}
              className="-mx-2"
            />
          </Section>

          <Section label="servers">
            {servers.length === 0 ? (
              <p className="text-xs text-faint">no saved servers yet.</p>
            ) : (
              <div className="space-y-2">
                {servers.map((server) => {
                  const isEditing = editingId === server.id;
                  const isBusy = busyId === server.id;
                  const isSigningOut = signingOutId === server.id;

                  return (
                    <div
                      key={server.id}
                      className="rounded-md border border-line bg-surface px-3 py-2.5"
                    >
                      {isEditing ? (
                        <form
                          onSubmit={(e) => void submitRename(e, server.id)}
                          className="flex items-center gap-2"
                        >
                          <TextInput
                            value={draftLabel}
                            onChange={(e) => setDraftLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                setEditingId(null);
                              }
                            }}
                            autoFocus
                            disabled={isBusy}
                            aria-label="server label"
                            className="min-w-0 flex-1"
                          />
                          <Button
                            variant="primary"
                            size="md"
                            type="submit"
                            disabled={isBusy || !draftLabel.trim()}
                          >
                            save
                          </Button>
                          <Button
                            variant="ghost"
                            size="md"
                            disabled={isBusy}
                            onClick={() => setEditingId(null)}
                          >
                            cancel
                          </Button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-raised text-xs font-semibold text-fg">
                              <ServerAvatar
                                label={server.label}
                                favicon={faviconByServer[server.id]}
                                size="list"
                              />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-fg">
                                {server.label}
                              </div>
                              <div className="truncate font-mono text-xs text-faint">
                                {server.origin}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isSigningOut}
                              onClick={() => startRename(server)}
                            >
                              rename
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isSigningOut}
                              onClick={() => void handleSignOut(server.id)}
                            >
                              {isSigningOut ? "signing out…" : "sign out"}
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={isSigningOut}
                              onClick={() => onRemoveServer(server.id)}
                            >
                              remove
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Section>

          <SettingsView
            scope="app"
            active={active}
            className="mx-0 max-w-none space-y-8 p-0 md:p-0"
          />

          <Section label="shortcuts">
            <div className="divide-y divide-line rounded-md border border-line bg-surface">
              {SHORTCUTS.map((row) => (
                <div
                  key={row.action}
                  className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                >
                  <span className="min-w-0 text-muted">{row.action}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {row.keys.map((key, index) => (
                      <span key={key} className="inline-flex items-center gap-1.5">
                        {index > 0 && row.sep && (
                          <span className="text-xs text-faint">{row.sep}</span>
                        )}
                        <kbd className="rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-fg">
                          {key}
                        </kbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </main>
  );
}
