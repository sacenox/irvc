import { useEffect, useState, type FormEvent } from "react";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Button, TextInput } from "../ui";
import AuthShell from "../components/AuthShell";
import { useServer } from "../lib/server";
import { toastInfo } from "../lib/toast";
import type { ServerInfo, User } from "../lib/types";

type RecoveryMethod = "code" | "email";
type EmailStep = "request" | "confirm";

export default function Recover({
  onRecover,
  onBack,
  active = true,
  serverLabel,
}: {
  onRecover: (u: User) => void;
  onBack: () => void;
  active?: boolean;
  serverLabel?: string;
}) {
  const server = useServer();
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [method, setMethod] = useState<RecoveryMethod>("code");
  const [emailStep, setEmailStep] = useState<EmailStep>("request");
  const [sentNotice, setSentNotice] = useState(false);
  const [username, setUsername] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    server
      .api<ServerInfo>("/info")
      .then((info) => {
        if (!alive) return;
        const enabled = Boolean(info.emailEnabled);
        setEmailEnabled(enabled);
        if (!enabled) setMethod("code");
      })
      .catch(() => {
        if (alive) {
          setEmailEnabled(false);
          setMethod("code");
        }
      });
    return () => {
      alive = false;
    };
  }, [server]);

  function switchMethod(next: RecoveryMethod) {
    if (next === method) return;
    setMethod(next);
    setError("");
    setCode("");
    setPassword("");
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (method === "code") {
        const user = await server.api<User>("/recover/code", {
          method: "POST",
          body: JSON.stringify({ username, code, password }),
        });
        toastInfo("password updated");
        onRecover(user);
        return;
      }
      if (emailStep === "request") {
        await server.api("/recover/email/request", {
          method: "POST",
          body: JSON.stringify({ identifier }),
        });
        setSentNotice(true);
        setEmailStep("confirm");
        setCode("");
        setPassword("");
        return;
      }
      const user = await server.api<User>("/recover/email/confirm", {
        method: "POST",
        body: JSON.stringify({ code, password }),
      });
      toastInfo("password updated");
      onRecover(user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const beforeForm = emailEnabled ? (
    <SegmentedControl
      aria-label="recovery method"
      value={method}
      onValueChange={(next) => {
        if (next === "code" || next === "email") switchMethod(next);
      }}
      className="segmented"
    >
      <SegmentedControlIndicator className="segmented-indicator" />
      <SegmentedControlItem value="code" className="segmented-item">
        recovery code
      </SegmentedControlItem>
      <SegmentedControlItem value="email" className="segmented-item">
        email
      </SegmentedControlItem>
    </SegmentedControl>
  ) : undefined;

  return (
    <AuthShell
      subtitle="recover account"
      serverLabel={serverLabel}
      serverOrigin={server.origin || undefined}
      beforeForm={beforeForm}
      onSubmit={submit}
    >
      {method === "code" ? (
        <>
          <TextInput
            name="username"
            value={username}
            onValueChange={setUsername}
            placeholder="username"
            autoFocus={active}
            autoComplete="username"
            disabled={busy}
          />
          <TextInput
            name="code"
            value={code}
            onValueChange={setCode}
            placeholder="recovery code"
            autoComplete="one-time-code"
            spellCheck={false}
            disabled={busy}
            className="font-mono"
          />
          <TextInput
            name="password"
            type="password"
            value={password}
            onValueChange={setPassword}
            placeholder="new password (min 8 characters)"
            autoComplete="new-password"
            disabled={busy}
          />
          {error && <p className="px-1 text-xs text-danger">{error}</p>}
          <Button variant="primary" size="lg" type="submit" disabled={busy} className="w-full">
            {busy ? "resetting…" : "reset password"}
          </Button>
        </>
      ) : emailStep === "request" ? (
        <>
          <TextInput
            name="identifier"
            value={identifier}
            onValueChange={setIdentifier}
            placeholder="username or recovery email"
            autoFocus={active}
            autoComplete="username"
            disabled={busy}
          />
          {error && <p className="px-1 text-xs text-danger">{error}</p>}
          <Button variant="primary" size="lg" type="submit" disabled={busy} className="w-full">
            {busy ? "sending…" : "send recovery code"}
          </Button>
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() => {
                setError("");
                setSentNotice(false);
                setEmailStep("confirm");
              }}
              disabled={busy}
              className="text-xs text-muted transition-colors hover:text-fg disabled:opacity-50"
            >
              already have a code?
            </button>
          </div>
        </>
      ) : (
        <>
          {sentNotice && (
            <p className="px-1 text-xs text-muted">
              if an account with a recovery email matches, a code was sent.
            </p>
          )}
          <TextInput
            name="code"
            value={code}
            onValueChange={setCode}
            placeholder="emailed recovery code"
            autoFocus={active}
            autoComplete="one-time-code"
            spellCheck={false}
            disabled={busy}
            className="font-mono"
          />
          <TextInput
            name="password"
            type="password"
            value={password}
            onValueChange={setPassword}
            placeholder="new password (min 8 characters)"
            autoComplete="new-password"
            disabled={busy}
          />
          {error && <p className="px-1 text-xs text-danger">{error}</p>}
          <Button variant="primary" size="lg" type="submit" disabled={busy} className="w-full">
            {busy ? "resetting…" : "reset password"}
          </Button>
          <div className="pt-1 text-center">
            <button
              type="button"
              onClick={() => {
                setError("");
                setEmailStep("request");
              }}
              disabled={busy}
              className="text-xs text-muted transition-colors hover:text-fg disabled:opacity-50"
            >
              send another code
            </button>
          </div>
        </>
      )}
      <div className="pt-1 text-center">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className="text-xs text-faint transition-colors hover:text-fg disabled:opacity-50"
        >
          back to sign in
        </button>
      </div>
    </AuthShell>
  );
}
