import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Button,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  TextInput,
} from "@irvc/ui";
import type { SavedServer } from "../shared/ipc";

export default function RenameDialog({
  server,
  onClose,
  onSave,
}: {
  server: SavedServer | null;
  onClose: () => void;
  onSave: (serverId: string, label: string) => Promise<void>;
}) {
  const [label, setLabel] = useState(server?.label ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLabel(server?.label ?? "");
    setError("");
    if (!server) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [server]);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!server) return;
    const trimmed = label.trim();
    if (!trimmed || saving) return;
    setError("");
    setSaving(true);
    try {
      await onSave(server.id, trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not rename server.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={server !== null}
      dismissible={!saving}
      closeOnOutsidePress={!saving}
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose();
        }
      }}
    >
      <DialogBackdrop className="dialog-backdrop z-40" />
      <DialogContent initialFocus={() => inputRef.current} className="dialog-panel z-50">
        {server && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1">
              <DialogTitle className="text-sm font-semibold text-fg">rename server</DialogTitle>
              <DialogDescription className="truncate font-mono text-xs text-faint">
                {server.origin}
              </DialogDescription>
            </div>

            <Field label="label">
              <TextInput
                ref={inputRef}
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing && (e.key === "Enter" || e.key === "Escape")) {
                    if (e.key === "Enter") e.preventDefault();
                    e.stopPropagation();
                  }
                }}
                disabled={saving}
              />
            </Field>

            {error && <p className="px-0.5 text-xs text-danger">{error}</p>}

            <div className="flex justify-end gap-2">
              <DialogClose render={<Button variant="secondary" size="sm" disabled={saving} />}>
                cancel
              </DialogClose>
              <Button variant="primary" size="sm" type="submit" disabled={saving || !label.trim()}>
                {saving ? "saving…" : "save"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
