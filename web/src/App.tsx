import { useState } from "react";
import { ServerApp, createServerClient } from "@irvc/ui";

const client = createServerClient({
  serverId: "web",
  origin: "",
  authMode: "cookie",
  enableBuildReload: true,
  enableDocumentTitle: true,
  syncAppPrefs: true,
});

function readInviteToken(): string | null {
  if (window.location.pathname !== "/join") return null;
  return new URLSearchParams(window.location.search).get("token") ?? "";
}

export default function App() {
  const [inviteToken, setInviteToken] = useState<string | null>(readInviteToken);

  return (
    <ServerApp
      client={client}
      initialInviteToken={inviteToken}
      onInviteConsumed={() => {
        window.history.replaceState(null, "", "/");
        setInviteToken(null);
      }}
    />
  );
}
