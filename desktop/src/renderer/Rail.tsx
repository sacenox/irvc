import { PhoneIncoming, Plus, Settings, Volume2 } from "lucide-react";
import type { SavedServer } from "../shared/ipc";
import ServerAvatar from "./ServerAvatar";

export type ActiveView =
  | { kind: "connect" }
  | { kind: "settings" }
  | { kind: "server"; serverId: string };

export default function Rail({
  servers,
  activeView,
  mountedServerIds,
  unreadByServer,
  voiceByServer,
  ringingByServer,
  faviconByServer,
  onSelectServer,
  onOpenConnect,
  onOpenSettings,
  onOpenServerMenu,
}: {
  servers: SavedServer[];
  activeView: ActiveView;
  mountedServerIds: ReadonlySet<string>;
  unreadByServer: Record<string, number>;
  voiceByServer: Record<string, boolean>;
  ringingByServer: Record<string, boolean>;
  faviconByServer: Record<string, string | null>;
  onSelectServer: (serverId: string) => void;
  onOpenConnect: () => void;
  onOpenSettings: () => void;
  onOpenServerMenu: (serverId: string, isConnected: boolean) => void;
}) {
  const isConnectActive = activeView.kind === "connect";
  const isSettingsActive = activeView.kind === "settings";

  return (
    <aside
      aria-label="servers"
      className="flex h-full w-14 shrink-0 flex-col items-center justify-between border-r border-line bg-surface select-none"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col items-center">
        {servers.length > 0 && (
          <div className="flex min-h-0 w-full flex-col items-center gap-2 overflow-y-auto pt-2.5 pb-1 scroll-none">
            {servers.map((server, idx) => {
              const isActive = activeView.kind === "server" && activeView.serverId === server.id;
              const isConnected = mountedServerIds.has(server.id);
              const unread = unreadByServer[server.id] ?? 0;
              const inVoice = voiceByServer[server.id] === true;
              const isRinging = ringingByServer[server.id] === true;
              const shortcut = idx < 9 ? ` (Ctrl+${idx + 1})` : "";
              const statusParts = [server.label];
              if (unread > 0) statusParts.push(`${unread} unread`);
              if (inVoice) statusParts.push("in voice");
              if (isRinging) statusParts.push("ringing");
              const ariaLabel = statusParts.join(", ");

              return (
                <div
                  key={server.id}
                  className="relative flex w-full shrink-0 items-center justify-center"
                >
                  <span
                    aria-hidden="true"
                    className={
                      isActive
                        ? "absolute left-0 h-6 w-0.5 rounded-r-full bg-accent transition-all"
                        : "absolute left-0 h-0 w-0.5 rounded-r-full bg-accent transition-all"
                    }
                  />
                  <button
                    type="button"
                    title={`${server.label} - ${server.origin}${shortcut}`}
                    aria-label={ariaLabel}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => onSelectServer(server.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onOpenServerMenu(server.id, isConnected);
                    }}
                    className={
                      isActive
                        ? "relative flex size-10 items-center justify-center rounded-lg border border-accent bg-raised text-xs font-semibold tracking-wide text-fg transition-colors"
                        : "relative flex size-10 items-center justify-center rounded-lg border border-line/80 bg-bg text-xs font-semibold tracking-wide text-muted transition-colors hover:border-line hover:bg-raised hover:text-fg"
                    }
                  >
                    <ServerAvatar
                      label={server.label}
                      favicon={faviconByServer[server.id]}
                      size="rail"
                    />
                    {isRinging && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-1 -left-1 flex size-4 animate-pulse items-center justify-center rounded-full bg-accent text-accent-fg shadow-sm"
                      >
                        <PhoneIncoming className="size-2.5" aria-hidden="true" />
                      </span>
                    )}
                    {unread > 0 && (
                      <span
                        aria-hidden="true"
                        className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[0.65rem] leading-none font-semibold tabular-nums text-accent-fg"
                      >
                        {unread > 99 ? "99+" : unread}
                      </span>
                    )}
                    {inVoice && (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-accent text-accent-fg shadow-sm"
                      >
                        <Volume2 className="size-2.5" aria-hidden="true" />
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div
          className={
            servers.length > 0
              ? "relative flex w-full shrink-0 items-center justify-center pt-1 pb-2.5"
              : "relative flex w-full shrink-0 items-center justify-center py-2.5"
          }
        >
          <span
            aria-hidden="true"
            className={
              isConnectActive
                ? "absolute left-0 h-6 w-0.5 rounded-r-full bg-accent transition-all"
                : "absolute left-0 h-0 w-0.5 rounded-r-full bg-accent transition-all"
            }
          />
          <button
            type="button"
            title="connect to server (Ctrl+Shift+N)"
            aria-label="connect to server"
            aria-current={isConnectActive ? "page" : undefined}
            onClick={onOpenConnect}
            className={
              isConnectActive
                ? "flex size-10 items-center justify-center rounded-lg border border-accent bg-raised text-accent transition-colors"
                : "flex size-10 items-center justify-center rounded-lg border border-dashed border-line text-muted transition-colors hover:border-accent/60 hover:bg-raised hover:text-fg"
            }
          >
            <Plus className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex w-full shrink-0 flex-col items-center border-t border-line py-2.5">
        <div className="relative flex w-full items-center justify-center">
          <span
            aria-hidden="true"
            className={
              isSettingsActive
                ? "absolute left-0 h-6 w-0.5 rounded-r-full bg-accent transition-all"
                : "absolute left-0 h-0 w-0.5 rounded-r-full bg-accent transition-all"
            }
          />
          <button
            type="button"
            title="desktop settings (Ctrl+,)"
            aria-label="desktop settings"
            aria-current={isSettingsActive ? "page" : undefined}
            onClick={onOpenSettings}
            className={
              isSettingsActive
                ? "flex size-10 items-center justify-center rounded-lg border border-accent bg-raised text-fg transition-colors"
                : "flex size-10 items-center justify-center rounded-lg border border-transparent text-muted transition-colors hover:bg-raised hover:text-fg"
            }
          >
            <Settings className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}
