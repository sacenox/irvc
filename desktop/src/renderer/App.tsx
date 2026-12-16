import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
  ServerApp,
  Spinner,
  createServerClient,
  effective,
  toastInfo,
  useAppTheme,
  type ServerClient,
} from "@irvc/ui";
import type { DesktopSettings, DesktopState, SavedServer, WindowState } from "../shared/ipc";
import ConnectView from "./ConnectView";
import DesktopSettingsView from "./DesktopSettingsView";
import Rail, { type ActiveView } from "./Rail";
import RenameDialog from "./RenameDialog";
import TitleBar from "./TitleBar";

function ServerPane({
  serverId,
  serverLabel,
  client,
  active,
  inviteToken,
  onInviteConsumed,
  onUnreadChange,
  onVoiceStateChange,
  onRingingChange,
}: {
  serverId: string;
  serverLabel: string;
  client: ServerClient;
  active: boolean;
  inviteToken: string | null;
  onInviteConsumed: (serverId: string) => void;
  onUnreadChange: (serverId: string, count: number) => void;
  onVoiceStateChange: (serverId: string, inVoice: boolean) => void;
  onRingingChange: (serverId: string, ringing: boolean) => void;
}) {
  const handleInviteConsumed = useCallback(
    () => onInviteConsumed(serverId),
    [onInviteConsumed, serverId],
  );
  const handleUnreadChange = useCallback(
    (count: number) => onUnreadChange(serverId, count),
    [onUnreadChange, serverId],
  );
  const handleVoiceStateChange = useCallback(
    (inVoice: boolean) => onVoiceStateChange(serverId, inVoice),
    [onVoiceStateChange, serverId],
  );
  const handleRingingChange = useCallback(
    (ringing: boolean) => onRingingChange(serverId, ringing),
    [onRingingChange, serverId],
  );

  return (
    <div
      className={active ? "flex h-full min-w-0 flex-1 flex-col" : "hidden h-full min-w-0 flex-1"}
    >
      <ServerApp
        client={client}
        serverLabel={serverLabel}
        settingsScope="server"
        active={active}
        initialInviteToken={inviteToken}
        onInviteConsumed={handleInviteConsumed}
        onUnreadChange={handleUnreadChange}
        onVoiceStateChange={handleVoiceStateChange}
        onRingingChange={handleRingingChange}
      />
    </div>
  );
}

export default function App() {
  const theme = useAppTheme();
  const [desktopState, setDesktopState] = useState<DesktopState | null>(null);
  const [windowState, setWindowState] = useState<WindowState>(() => ({
    maximized: false,
    fullscreen: false,
    showControls: !navigator.userAgent.includes("Macintosh"),
  }));
  const [activeView, setActiveView] = useState<ActiveView>({ kind: "connect" });
  const [lastActiveServerId, setLastActiveServerId] = useState<string | null>(null);
  const [disconnectedIds, setDisconnectedIds] = useState<Set<string>>(() => new Set());
  const [reloadSeqByServer, setReloadSeqByServer] = useState<Record<string, number>>({});
  const [unreadByServer, setUnreadByServer] = useState<Record<string, number>>({});
  const [voiceByServer, setVoiceByServer] = useState<Record<string, boolean>>({});
  const [ringingByServer, setRingingByServer] = useState<Record<string, boolean>>({});
  const [faviconByServer, setFaviconByServer] = useState<Record<string, string | null>>({});
  const [pendingInvites, setPendingInvites] = useState<Record<string, string>>({});
  const [renamingServerId, setRenamingServerId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<SavedServer | null>(null);
  const [removing, setRemoving] = useState(false);

  const clientsRef = useRef<Map<string, { origin: string; client: ServerClient }>>(new Map());
  const mountedRef = useRef(true);
  const fetchedFaviconsRef = useRef<Map<string, string>>(new Map());
  const faviconSeqRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchServerFavicon = useCallback((serverId: string, force = false) => {
    const seq = (faviconSeqRef.current.get(serverId) ?? 0) + 1;
    faviconSeqRef.current.set(serverId, seq);
    void window.irvcDesktop
      .getServerFavicon(serverId, force)
      .then((icon) => {
        if (!mountedRef.current || faviconSeqRef.current.get(serverId) !== seq) return;
        setFaviconByServer((prev) =>
          prev[serverId] === icon ? prev : { ...prev, [serverId]: icon },
        );
      })
      .catch(() => {});
  }, []);

  const getServerClient = useCallback((server: SavedServer): ServerClient => {
    const existing = clientsRef.current.get(server.id);
    if (existing && existing.origin === server.origin) {
      return existing.client;
    }
    const client = createServerClient({
      serverId: server.id,
      origin: server.origin,
      authMode: "bearer",
      onAuthToken: async (token) => {
        await window.irvcDesktop.setServerToken(server.id, token);
      },
      enableBuildReload: false,
      enableDocumentTitle: false,
    });
    clientsRef.current.set(server.id, { origin: server.origin, client });
    return client;
  }, []);

  useEffect(() => {
    let alive = true;
    void window.irvcDesktop.getState().then((initial) => {
      if (!alive) return;
      setDesktopState(initial);
      if (initial.servers.length > 0) {
        const startId =
          initial.lastServerId && initial.servers.some((s) => s.id === initial.lastServerId)
            ? initial.lastServerId
            : initial.servers[0].id;
        setActiveView({ kind: "server", serverId: startId });
        setLastActiveServerId(startId);
      } else {
        setActiveView({ kind: "connect" });
        setLastActiveServerId(null);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void window.irvcDesktop
      .getWindowState()
      .then((state) => {
        if (alive) {
          setWindowState(state);
        }
      })
      .catch(() => {});
    const unsubscribe = window.irvcDesktop.onWindowStateChange((state) => {
      setWindowState(state);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const bg = effective("bg");
    if (bg) {
      void window.irvcDesktop.setWindowBackground(bg);
    }
  }, [theme.prefs]);

  useEffect(() => {
    void window.irvcDesktop.setNativeTheme(theme.prefs.mode);
  }, [theme.prefs.mode]);

  const servers = desktopState?.servers ?? [];
  const keepServersConnected = desktopState?.settings.keepServersConnected ?? false;

  const mountedServers = useMemo(() => {
    if (servers.length === 0) return [];
    if (keepServersConnected) {
      return servers.filter((s) => !disconnectedIds.has(s.id));
    }
    const targetId = activeView.kind === "server" ? activeView.serverId : lastActiveServerId;
    if (!targetId) return [];
    const found = servers.find((s) => s.id === targetId);
    return found ? [found] : [];
  }, [servers, keepServersConnected, disconnectedIds, activeView, lastActiveServerId]);

  const mountedServerIds = useMemo(
    () => new Set(mountedServers.map((s) => s.id)),
    [mountedServers],
  );

  useEffect(() => {
    const serverIds = new Set(servers.map((s) => s.id));
    for (const id of clientsRef.current.keys()) {
      if (!serverIds.has(id)) {
        clientsRef.current.delete(id);
      }
    }
    for (const id of fetchedFaviconsRef.current.keys()) {
      if (!serverIds.has(id)) {
        fetchedFaviconsRef.current.delete(id);
        faviconSeqRef.current.delete(id);
      }
    }
    setFaviconByServer((prev) => {
      let changed = false;
      const next: Record<string, string | null> = {};
      for (const [id, icon] of Object.entries(prev)) {
        if (serverIds.has(id)) {
          next[id] = icon;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    for (const server of servers) {
      if (fetchedFaviconsRef.current.get(server.id) === server.origin) {
        continue;
      }
      fetchedFaviconsRef.current.set(server.id, server.origin);
      fetchServerFavicon(server.id, false);
    }
  }, [servers, fetchServerFavicon]);

  useEffect(() => {
    setUnreadByServer((prev) => {
      let changed = false;
      const next: Record<string, number> = {};
      for (const [id, count] of Object.entries(prev)) {
        if (mountedServerIds.has(id)) {
          next[id] = count;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setVoiceByServer((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, inVoice] of Object.entries(prev)) {
        if (mountedServerIds.has(id)) {
          next[id] = inVoice;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setRingingByServer((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, ringing] of Object.entries(prev)) {
        if (mountedServerIds.has(id)) {
          next[id] = ringing;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [mountedServerIds]);

  const handleSelectServer = useCallback((serverId: string) => {
    setDisconnectedIds((prev) => {
      if (!prev.has(serverId)) return prev;
      const next = new Set(prev);
      next.delete(serverId);
      return next;
    });
    setActiveView({ kind: "server", serverId });
    setLastActiveServerId(serverId);
    void window.irvcDesktop.selectServer(serverId).then((nextState) => {
      setDesktopState(nextState);
    });
  }, []);

  const handleReloadServer = useCallback(
    (serverId: string) => {
      setDisconnectedIds((prev) => {
        if (!prev.has(serverId)) return prev;
        const next = new Set(prev);
        next.delete(serverId);
        return next;
      });
      setReloadSeqByServer((prev) => ({ ...prev, [serverId]: (prev[serverId] ?? 0) + 1 }));
      setActiveView({ kind: "server", serverId });
      setLastActiveServerId(serverId);
      fetchServerFavicon(serverId, true);
      void window.irvcDesktop.selectServer(serverId).then((nextState) => {
        setDesktopState(nextState);
      });
    },
    [fetchServerFavicon],
  );

  const handleDisconnectServer = useCallback(
    (serverId: string) => {
      if (keepServersConnected) {
        setDisconnectedIds((prev) => {
          const next = new Set(prev);
          next.add(serverId);
          return next;
        });
      }
      setLastActiveServerId((prev) => (prev === serverId ? null : prev));
      setActiveView((prev) =>
        prev.kind === "server" && prev.serverId === serverId ? { kind: "connect" } : prev,
      );
      setUnreadByServer((prev) => {
        if (!(serverId in prev)) return prev;
        const next = { ...prev };
        delete next[serverId];
        return next;
      });
      setVoiceByServer((prev) => {
        if (!(serverId in prev)) return prev;
        const next = { ...prev };
        delete next[serverId];
        return next;
      });
      setRingingByServer((prev) => {
        if (!(serverId in prev)) return prev;
        const next = { ...prev };
        delete next[serverId];
        return next;
      });
    },
    [keepServersConnected],
  );

  const handleRenameServer = useCallback(async (serverId: string, label: string) => {
    const nextState = await window.irvcDesktop.renameServer(serverId, label);
    setDesktopState(nextState);
  }, []);

  const handleRemoveServer = useCallback(async (serverId: string) => {
    const nextState = await window.irvcDesktop.removeServer(serverId);
    setDesktopState(nextState);
    setDisconnectedIds((prev) => {
      if (!prev.has(serverId)) return prev;
      const next = new Set(prev);
      next.delete(serverId);
      return next;
    });
    setPendingInvites((prev) => {
      if (!(serverId in prev)) return prev;
      const next = { ...prev };
      delete next[serverId];
      return next;
    });
    setRingingByServer((prev) => {
      if (!(serverId in prev)) return prev;
      const next = { ...prev };
      delete next[serverId];
      return next;
    });
    fetchedFaviconsRef.current.delete(serverId);
    faviconSeqRef.current.delete(serverId);
    setFaviconByServer((prev) => {
      if (!(serverId in prev)) return prev;
      const next = { ...prev };
      delete next[serverId];
      return next;
    });
    setRenamingServerId((prev) => (prev === serverId ? null : prev));
    setLastActiveServerId((prev) => (prev === serverId ? nextState.lastServerId : prev));
    setActiveView((prev) => {
      if (prev.kind === "server" && prev.serverId === serverId) {
        return nextState.lastServerId
          ? { kind: "server", serverId: nextState.lastServerId }
          : { kind: "connect" };
      }
      return prev;
    });
  }, []);

  const requestRemoveServer = useCallback(
    (serverId: string) => {
      const target = servers.find((s) => s.id === serverId);
      if (target) {
        setPendingRemove(target);
      }
    },
    [servers],
  );

  const confirmRemoveServer = useCallback(async () => {
    if (!pendingRemove || removing) return;
    setRemoving(true);
    try {
      await handleRemoveServer(pendingRemove.id);
      setPendingRemove(null);
    } finally {
      setRemoving(false);
    }
  }, [pendingRemove, removing, handleRemoveServer]);

  const handleSignOutServer = useCallback(
    async (serverId: string) => {
      const server = servers.find((s) => s.id === serverId);
      if (server) {
        await getServerClient(server)
          .api("/logout", { method: "POST", signal: AbortSignal.timeout(3000) })
          .catch(() => {});
      }
      await window.irvcDesktop.clearServerToken(serverId);
      setReloadSeqByServer((prev) => ({ ...prev, [serverId]: (prev[serverId] ?? 0) + 1 }));
      setUnreadByServer((prev) => ({ ...prev, [serverId]: 0 }));
      setVoiceByServer((prev) => ({ ...prev, [serverId]: false }));
      setRingingByServer((prev) => ({ ...prev, [serverId]: false }));
      toastInfo(server ? `signed out of ${server.label}` : "signed out");
    },
    [servers, getServerClient],
  );

  const handleUpdateSettings = useCallback((patch: Partial<DesktopSettings>) => {
    if (patch.keepServersConnected === true) {
      setDisconnectedIds(new Set());
    }
    void window.irvcDesktop.updateSettings(patch).then((nextState) => {
      setDesktopState(nextState);
    });
  }, []);

  const handleConnected = useCallback(
    (server: SavedServer, inviteToken: string | null, nextState: DesktopState) => {
      setDesktopState(nextState);
      setDisconnectedIds((prev) => {
        if (!prev.has(server.id)) return prev;
        const next = new Set(prev);
        next.delete(server.id);
        return next;
      });
      if (inviteToken) {
        setPendingInvites((prev) => ({ ...prev, [server.id]: inviteToken }));
      }
      setActiveView({ kind: "server", serverId: server.id });
      setLastActiveServerId(server.id);
    },
    [],
  );

  const handleInviteConsumed = useCallback((serverId: string) => {
    setPendingInvites((prev) => {
      if (!(serverId in prev)) return prev;
      const next = { ...prev };
      delete next[serverId];
      return next;
    });
  }, []);

  const handleUnreadChange = useCallback((serverId: string, count: number) => {
    setUnreadByServer((prev) => (prev[serverId] === count ? prev : { ...prev, [serverId]: count }));
  }, []);

  const handleVoiceStateChange = useCallback((serverId: string, inVoice: boolean) => {
    setVoiceByServer((prev) =>
      prev[serverId] === inVoice ? prev : { ...prev, [serverId]: inVoice },
    );
  }, []);

  const handleRingingChange = useCallback((serverId: string, ringing: boolean) => {
    setRingingByServer((prev) =>
      prev[serverId] === ringing ? prev : { ...prev, [serverId]: ringing },
    );
  }, []);

  useEffect(() => {
    return window.irvcDesktop.onServerMenuAction(({ serverId, action }) => {
      switch (action) {
        case "reload":
          handleReloadServer(serverId);
          break;
        case "copy-url":
          toastInfo("server URL copied");
          break;
        case "rename":
          setRenamingServerId(serverId);
          break;
        case "disconnect":
          handleDisconnectServer(serverId);
          break;
        case "remove":
          requestRemoveServer(serverId);
          break;
      }
    });
  }, [handleReloadServer, handleDisconnectServer, requestRemoveServer]);

  const windowTitle = useMemo(() => {
    const totalUnread = Object.values(unreadByServer).reduce(
      (sum, count) => sum + (count > 0 ? count : 0),
      0,
    );
    let base = "irvc";
    if (desktopState) {
      if (activeView.kind === "connect") {
        base = "irvc - connect";
      } else if (activeView.kind === "settings") {
        base = "irvc - desktop settings";
      } else {
        const server = servers.find((s) => s.id === activeView.serverId);
        if (server) {
          base = `irvc - ${server.label}`;
        }
      }
    }
    return totalUnread > 0 ? `(${totalUnread}) ${base}` : base;
  }, [desktopState, activeView, servers, unreadByServer]);

  useEffect(() => {
    document.title = windowTitle;
    void window.irvcDesktop.setWindowTitle(windowTitle);
  }, [windowTitle]);

  const returnServerId = useMemo(
    () =>
      lastActiveServerId && servers.some((s) => s.id === lastActiveServerId)
        ? lastActiveServerId
        : null,
    [lastActiveServerId, servers],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (mod && e.shiftKey && !e.altKey && lower === "i") {
        e.preventDefault();
        void window.irvcDesktop.toggleDevTools();
        return;
      }

      if (renamingServerId !== null || pendingRemove !== null) {
        return;
      }

      if (mod && !e.shiftKey && !e.altKey && e.key >= "1" && e.key <= "9") {
        const target = servers[Number.parseInt(e.key, 10) - 1];
        if (target) {
          e.preventDefault();
          handleSelectServer(target.id);
        }
        return;
      }

      if (mod && e.shiftKey && !e.altKey && lower === "n") {
        e.preventDefault();
        setActiveView({ kind: "connect" });
        return;
      }

      if (mod && !e.altKey && (e.key === "," || e.key === "<" || e.code === "Comma")) {
        e.preventDefault();
        setActiveView({ kind: "settings" });
        return;
      }

      if ((mod && !e.shiftKey && !e.altKey && lower === "r") || e.key === "F5") {
        if (activeView.kind === "server") {
          e.preventDefault();
          handleReloadServer(activeView.serverId);
        }
        return;
      }

      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        (activeView.kind === "connect" || activeView.kind === "settings") &&
        returnServerId
      ) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable ||
          target?.closest("[role='listbox'], [role='menu'], [role='dialog'], [role='alertdialog']")
        ) {
          return;
        }
        e.preventDefault();
        setActiveView({ kind: "server", serverId: returnServerId });
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    servers,
    activeView,
    returnServerId,
    renamingServerId,
    pendingRemove,
    handleSelectServer,
    handleReloadServer,
  ]);

  const renamingServer = useMemo(
    () => (renamingServerId ? (servers.find((s) => s.id === renamingServerId) ?? null) : null),
    [renamingServerId, servers],
  );

  const handleMinimizeWindow = useCallback(() => {
    void window.irvcDesktop.minimizeWindow();
  }, []);

  const handleToggleMaximizeWindow = useCallback(() => {
    void window.irvcDesktop.toggleMaximizeWindow();
  }, []);

  const handleCloseWindow = useCallback(() => {
    void window.irvcDesktop.closeWindow();
  }, []);

  const titleBar = !windowState.fullscreen ? (
    <TitleBar
      title={windowTitle}
      maximized={windowState.maximized}
      showControls={windowState.showControls}
      onMinimize={handleMinimizeWindow}
      onToggleMaximize={handleToggleMaximizeWindow}
      onClose={handleCloseWindow}
    />
  ) : null;

  if (!desktopState) {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden bg-bg text-fg">
        {titleBar}
        <div className="flex min-h-0 flex-1 items-center justify-center bg-bg">
          <Spinner />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-bg text-fg">
      {titleBar}

      <div className="flex min-h-0 w-full flex-1 overflow-hidden">
        <Rail
          servers={servers}
          activeView={activeView}
          mountedServerIds={mountedServerIds}
          unreadByServer={unreadByServer}
          voiceByServer={voiceByServer}
          ringingByServer={ringingByServer}
          faviconByServer={faviconByServer}
          onSelectServer={handleSelectServer}
          onOpenConnect={() => setActiveView({ kind: "connect" })}
          onOpenSettings={() => setActiveView({ kind: "settings" })}
          onOpenServerMenu={(serverId, isConnected) => {
            void window.irvcDesktop.openServerMenu(serverId, isConnected);
          }}
        />

        <div className="flex h-full min-w-0 flex-1 overflow-hidden">
          {activeView.kind === "connect" && (
            <ConnectView
              servers={servers}
              faviconByServer={faviconByServer}
              onConnected={handleConnected}
              onSelectServer={handleSelectServer}
              onRemoveServer={requestRemoveServer}
            />
          )}

          {activeView.kind === "settings" && (
            <DesktopSettingsView
              active={activeView.kind === "settings"}
              settings={desktopState.settings}
              servers={servers}
              faviconByServer={faviconByServer}
              onClose={
                returnServerId
                  ? () => setActiveView({ kind: "server", serverId: returnServerId })
                  : undefined
              }
              onUpdateSettings={handleUpdateSettings}
              onRenameServer={handleRenameServer}
              onSignOutServer={handleSignOutServer}
              onRemoveServer={requestRemoveServer}
            />
          )}

          {mountedServers.map((server) => {
            const isActive = activeView.kind === "server" && activeView.serverId === server.id;
            const reloadSeq = reloadSeqByServer[server.id] ?? 0;
            return (
              <ServerPane
                key={`${server.id}:${reloadSeq}`}
                serverId={server.id}
                serverLabel={server.label}
                client={getServerClient(server)}
                active={isActive}
                inviteToken={pendingInvites[server.id] ?? null}
                onInviteConsumed={handleInviteConsumed}
                onUnreadChange={handleUnreadChange}
                onVoiceStateChange={handleVoiceStateChange}
                onRingingChange={handleRingingChange}
              />
            );
          })}
        </div>
      </div>

      <RenameDialog
        server={renamingServer}
        onClose={() => setRenamingServerId(null)}
        onSave={handleRenameServer}
      />

      <AlertDialog
        open={pendingRemove !== null}
        dismissible={!removing}
        onOpenChange={(open) => {
          if (!open && !removing) {
            setPendingRemove(null);
          }
        }}
      >
        <AlertDialogBackdrop className="dialog-backdrop z-40" />
        <AlertDialogContent className="dialog-panel z-50 space-y-4">
          {pendingRemove && (
            <>
              <div className="space-y-1.5">
                <AlertDialogTitle className="text-sm font-semibold">
                  remove {pendingRemove.label}?
                </AlertDialogTitle>
                <AlertDialogDescription className="space-y-1 text-xs text-muted">
                  <span className="block truncate font-mono text-faint">
                    {pendingRemove.origin}
                  </span>
                  <span className="block">
                    this removes the saved server and signs out its stored session.
                  </span>
                </AlertDialogDescription>
              </div>
              <div className="flex justify-end gap-2">
                <AlertDialogClose
                  render={<Button variant="secondary" size="sm" disabled={removing} />}
                >
                  cancel
                </AlertDialogClose>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={removing}
                  onClick={() => void confirmRemoveServer()}
                >
                  {removing ? "removing…" : "remove"}
                </Button>
              </div>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
