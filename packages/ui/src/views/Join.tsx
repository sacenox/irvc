import { useEffect, useState, type FormEvent } from "react";
import { Button, Centered, Spinner, TextInput } from "../ui";
import AuthShell from "../components/AuthShell";
import { useServer } from "../lib/server";
import type { User } from "../lib/types";

export default function Join({
  token,
  onJoin,
  onSignIn,
  active = true,
  serverLabel,
}: {
  token: string;
  onJoin: (u: User) => void;
  onSignIn?: () => void;
  active?: boolean;
  serverLabel?: string;
}) {
  const server = useServer();
  const [valid, setValid] = useState<boolean | null>(() => (token ? null : false));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setValid(false);
      return;
    }
    let alive = true;
    setValid(null);
    server
      .api(`/invites/${encodeURIComponent(token)}`)
      .then(() => {
        if (alive) setValid(true);
      })
      .catch(() => {
        if (alive) setValid(false);
      });
    return () => {
      alive = false;
    };
  }, [server, token]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setError("");
    setBusy(true);
    try {
      onJoin(
        await server.api<User>("/claim", {
          method: "POST",
          body: JSON.stringify({
            token,
            username: form.get("username"),
            password: form.get("password"),
          }),
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (valid === null) {
    return (
      <div className="flex h-full overflow-y-auto bg-bg">
        <Centered>
          <Spinner />
        </Centered>
      </div>
    );
  }
  if (!valid) {
    return (
      <div className="flex h-full overflow-y-auto bg-bg">
        <Centered>
          <div className="flex flex-col items-center gap-3 text-center">
            <p>this invite is invalid or has expired</p>
            {onSignIn && (
              <Button variant="secondary" size="sm" onClick={onSignIn}>
                sign in
              </Button>
            )}
          </div>
        </Centered>
      </div>
    );
  }

  return (
    <AuthShell
      subtitle="join"
      serverLabel={serverLabel}
      serverOrigin={server.origin || undefined}
      onSubmit={submit}
    >
      <TextInput
        name="username"
        placeholder="username"
        autoFocus={active}
        autoComplete="username"
        disabled={busy}
      />
      <TextInput
        name="password"
        type="password"
        placeholder="password (min 8 characters)"
        autoComplete="new-password"
        disabled={busy}
      />
      {error && <p className="px-1 text-xs text-danger">{error}</p>}
      <Button variant="primary" size="lg" type="submit" disabled={busy} className="w-full">
        {busy ? "joining…" : "join"}
      </Button>
    </AuthShell>
  );
}
