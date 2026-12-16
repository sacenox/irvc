import { useState, type FormEvent } from "react";
import { Button, TextInput } from "../ui";
import AuthShell from "../components/AuthShell";
import { useServer } from "../lib/server";
import type { User } from "../lib/types";

export default function Login({
  onLogin,
  onRecover,
  active = true,
  serverLabel,
}: {
  onLogin: (u: User) => void;
  onRecover?: () => void;
  active?: boolean;
  serverLabel?: string;
}) {
  const server = useServer();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setError("");
    setBusy(true);
    try {
      onLogin(
        await server.api<User>("/login", {
          method: "POST",
          body: JSON.stringify({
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

  return (
    <AuthShell
      subtitle="sign in"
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
        placeholder="password"
        autoComplete="current-password"
        disabled={busy}
      />
      {error && <p className="px-1 text-xs text-danger">{error}</p>}
      <Button variant="primary" size="lg" type="submit" disabled={busy} className="w-full">
        {busy ? "entering…" : "enter"}
      </Button>
      {onRecover && (
        <div className="pt-1 text-center">
          <button
            type="button"
            onClick={onRecover}
            disabled={busy}
            className="text-xs text-muted transition-colors hover:text-fg disabled:opacity-50"
          >
            recover account
          </button>
        </div>
      )}
    </AuthShell>
  );
}
