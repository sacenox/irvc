import { useEffect, useState } from "react";
import { Spinner } from "./ui";
import { ServerProvider, type ServerClient } from "./lib/server";
import type { User } from "./lib/types";
import Chat from "./views/Chat";
import Join from "./views/Join";
import Login from "./views/Login";
import Recover from "./views/Recover";

export interface ServerAppProps {
  client: ServerClient;
  serverLabel?: string;
  settingsScope?: "all" | "server";
  initialInviteToken?: string | null;
  active?: boolean;
  onInviteConsumed?: () => void;
  onUnreadChange?: (count: number) => void;
  onVoiceStateChange?: (inVoice: boolean) => void;
  onRingingChange?: (ringing: boolean) => void;
  onUserChange?: (user: User | null) => void;
}

export default function ServerApp({
  client,
  serverLabel,
  settingsScope = "all",
  initialInviteToken = null,
  active = true,
  onInviteConsumed,
  onUnreadChange,
  onVoiceStateChange,
  onRingingChange,
  onUserChange,
}: ServerAppProps) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [inviteToken, setInviteToken] = useState<string | null>(initialInviteToken);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    setInviteToken(initialInviteToken);
    if (initialInviteToken !== null) setRecovering(false);
  }, [initialInviteToken]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setUser(null);
    setRecovering(false);
    client
      .api<User>("/me")
      .then((me) => {
        if (alive) setUser(me);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    if (!loading) onUserChange?.(user);
  }, [loading, user, onUserChange]);

  useEffect(() => {
    if (!user) {
      onUnreadChange?.(0);
      onVoiceStateChange?.(false);
      onRingingChange?.(false);
    }
  }, [user, onUnreadChange, onVoiceStateChange, onRingingChange]);

  return (
    <ServerProvider client={client} active={active}>
      {loading ? (
        <div className="flex h-full items-center justify-center bg-bg">
          <Spinner />
        </div>
      ) : !user && inviteToken !== null ? (
        <Join
          token={inviteToken}
          active={active}
          serverLabel={serverLabel}
          onSignIn={() => {
            setInviteToken(null);
            onInviteConsumed?.();
          }}
          onJoin={(u) => {
            setInviteToken(null);
            onInviteConsumed?.();
            setUser(u);
          }}
        />
      ) : !user && recovering ? (
        <Recover
          active={active}
          serverLabel={serverLabel}
          onBack={() => setRecovering(false)}
          onRecover={(u) => {
            setRecovering(false);
            setUser(u);
          }}
        />
      ) : !user ? (
        <Login
          active={active}
          serverLabel={serverLabel}
          onLogin={setUser}
          onRecover={() => setRecovering(true)}
        />
      ) : (
        <Chat
          user={user}
          active={active}
          serverLabel={serverLabel}
          settingsScope={settingsScope}
          onLogout={() => setUser(null)}
          onUnreadChange={onUnreadChange}
          onVoiceStateChange={onVoiceStateChange}
          onRingingChange={onRingingChange}
        />
      )}
    </ServerProvider>
  );
}
