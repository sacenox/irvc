import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, ChevronDown, Copy, Minus, Moon, Plus, Sun, Trash2, Upload } from "lucide-react";
import { Room } from "livekit-client";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { cn } from "cn";
import { Button, Field, IconButton, Section, Select, Slider, TextInput, Toggle } from "../ui";
import { useEmojis } from "../lib/emoji";
import { useAppSettings, useAppTheme } from "../lib/prefs";
import { useOptionalServer } from "../lib/server";
import {
  DEFAULT_FONT_SIZE,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  clampFontSize,
  monoFontOptions,
  uiFontOptions,
  type AudioPresetName,
  type MonoFont,
  type ScreenShareQuality,
  type Settings as Prefs,
  type SettingsPatch,
  type UiFont,
} from "../lib/settings";
import { toast, toastInfo } from "../lib/toast";
import {
  TOKENS,
  effective,
  presets,
  tokenLabels,
  type Mode,
  type PresetId,
  type ThemePrefs,
  type Token,
} from "../lib/theme";
import type { Scheme } from "../lib/scheme";
import type { RecoverySettings } from "../lib/types";
import { useMicPreview, type Voice } from "../lib/voice";
import ProfileAvatarEditor from "../components/ProfileAvatarEditor";

const minDb = -60;
const maxDb = -10;

const dbPct = (db: number) => Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb))) * 100;

const audioPresets: { value: AudioPresetName; label: string }[] = [
  { value: "telephone", label: "telephone · 12 kbps" },
  { value: "speech", label: "speech · 24 kbps" },
  { value: "music", label: "music · 48 kbps" },
  { value: "musicStereo", label: "music stereo · 64 kbps" },
  { value: "musicHighQuality", label: "high quality · 96 kbps" },
  { value: "musicHighQualityStereo", label: "high quality stereo · 128 kbps" },
];

function useDevices(kind: MediaDeviceKind, enabled: boolean) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const refresh = async () => {
      const list = await Room.getLocalDevices(kind, false).catch(() => []);
      if (alive) setDevices(list.filter((d) => d.deviceId));
    };
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => {
      alive = false;
      navigator.mediaDevices?.removeEventListener("devicechange", refresh);
    };
  }, [kind, enabled]);
  return devices;
}

export type SettingsScope = "all" | "app" | "server";

export interface SettingsViewProps {
  settings?: Prefs;
  update?: (patch: SettingsPatch) => void;
  voice?: Voice;
  trusted?: boolean;
  username?: string;
  avatar?: string;
  onAvatarChange?: (nextAvatar: string) => void;
  theme?: {
    prefs: ThemePrefs;
    setMode: (m: Mode) => void;
    setPreset: (p: PresetId) => void;
    setToken: (t: Token, color: string) => void;
    setScheme: (s: Scheme) => void;
    setSkittles: (v: boolean) => void;
  };
  scope?: SettingsScope;
  active?: boolean;
  className?: string;
}

export default function SettingsView({
  settings: settingsProp,
  update: updateProp,
  voice,
  theme: themeProp,
  trusted = false,
  username,
  avatar = "",
  onAvatarChange,
  scope = "all",
  active = true,
  className,
}: SettingsViewProps) {
  const appSettings = useAppSettings();
  const appTheme = useAppTheme();
  const settings = settingsProp ?? appSettings.settings;
  const update = updateProp ?? appSettings.update;
  const theme = themeProp ?? appTheme;
  const showApp = scope !== "server";
  const showServer = scope !== "app";
  const [testingMic, setTestingMic] = useState(false);

  useEffect(() => {
    if (!active) setTestingMic(false);
  }, [active]);

  const mics = useDevices("audioinput", active && showApp);
  const speakers = useDevices("audiooutput", active && showApp);
  const live = voice?.status === "live";
  const preview = useMicPreview(settings, active && showApp && !live && testingMic);
  const meter = live ? voice.micLevel : preview;
  const meterActive = active && showApp && (live || testingMic);
  const { prefs, setMode, setPreset, setToken, setScheme, setSkittles } = theme;

  return (
    <div className={cn("mx-auto w-full max-w-xl space-y-8 px-5 py-6 md:px-6", className)}>
      {showApp && (
        <>
          <Section label="Appearance">
            <Field label="UI font">
              <Select
                value={settings.font}
                onChange={(v) => update({ font: v as UiFont })}
                options={uiFontOptions}
              />
            </Field>
            <Field label="code font">
              <Select
                value={settings.monoFont}
                onChange={(v) => update({ monoFont: v as MonoFont })}
                options={monoFontOptions}
              />
            </Field>
            <div className="space-y-1.5 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-muted">text size</span>
                <div className="flex items-center gap-2">
                  {settings.fontSize !== DEFAULT_FONT_SIZE && (
                    <button
                      type="button"
                      onClick={() => update({ fontSize: DEFAULT_FONT_SIZE })}
                      className="text-xs text-faint hover:text-fg"
                    >
                      reset
                    </button>
                  )}
                  <span className="min-w-10 text-right font-mono text-xs tabular-nums text-fg">
                    {settings.fontSize}px
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <IconButton
                  label="decrease text size"
                  size="sm"
                  disabled={settings.fontSize <= MIN_FONT_SIZE}
                  onClick={() => update((s) => ({ fontSize: clampFontSize(s.fontSize - 1) }))}
                >
                  <Minus size={14} aria-hidden="true" />
                </IconButton>
                <Slider
                  min={MIN_FONT_SIZE}
                  max={MAX_FONT_SIZE}
                  step={1}
                  value={settings.fontSize}
                  label="text size"
                  onChange={(v) => update({ fontSize: clampFontSize(v) })}
                  className="min-w-0 flex-1"
                />
                <IconButton
                  label="increase text size"
                  size="sm"
                  disabled={settings.fontSize >= MAX_FONT_SIZE}
                  onClick={() => update((s) => ({ fontSize: clampFontSize(s.fontSize + 1) }))}
                >
                  <Plus size={14} aria-hidden="true" />
                </IconButton>
              </div>
            </div>
            <Toggle
              label="skittles"
              checked={prefs.skittles}
              onChange={setSkittles}
              className="-mx-2"
            />
            <Field label="palette">
              <Select
                value={prefs.preset}
                onChange={(v) => setPreset(v as PresetId)}
                options={presets.map((p) => ({ value: p.id, label: p.label }))}
              />
            </Field>
            <div className="pt-1">
              <SegmentedControl
                aria-label="color mode"
                value={prefs.mode}
                onValueChange={(next) => {
                  if (next === "light" || next === "dark") setMode(next);
                }}
                className="segmented"
              >
                <SegmentedControlIndicator className="segmented-indicator" />
                <SegmentedControlItem value="light" className="segmented-item">
                  <Sun size={14} aria-hidden="true" /> light
                </SegmentedControlItem>
                <SegmentedControlItem value="dark" className="segmented-item">
                  <Moon size={14} aria-hidden="true" /> dark
                </SegmentedControlItem>
              </SegmentedControl>
            </div>
            {prefs.preset === "custom" && (
              <>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 pt-1 sm:grid-cols-2">
                  {TOKENS.map((t) => (
                    <ColorField
                      key={t}
                      token={t}
                      mode={prefs.mode}
                      preset={prefs.base}
                      override={prefs.overrides[prefs.mode][t]}
                      onChange={(color) => setToken(t, color)}
                    />
                  ))}
                </div>
                <Field label="load palette">
                  <SchemePicker current={prefs.scheme?.name} onPick={setScheme} />
                </Field>
              </>
            )}
          </Section>

          <Section label="Chat">
            <Toggle
              label="typing indicator"
              checked={settings.typingIndicator}
              onChange={(v) => update({ typingIndicator: v })}
              className="-mx-2"
            />
            <Toggle
              label="hide previews"
              checked={settings.hidePreviews}
              onChange={(v) => update({ hidePreviews: v })}
              className="-mx-2"
            />
            <Toggle
              label="collapse previews by default"
              checked={settings.collapsePreviews}
              disabled={settings.hidePreviews}
              onChange={(v) => update({ collapsePreviews: v })}
              className="-mx-2"
            />
            <Toggle
              label="render custom emojis"
              checked={settings.showCustomEmojis}
              onChange={(v) => update({ showCustomEmojis: v })}
              className="-mx-2"
            />
            <Toggle
              label="show avatars"
              checked={settings.showAvatars}
              onChange={(v) => update({ showAvatars: v })}
              className="-mx-2"
            />
            <Toggle
              label="emoji autocomplete (:)"
              checked={settings.emojiAutocomplete}
              onChange={(v) => update({ emojiAutocomplete: v })}
              className="-mx-2"
            />
          </Section>
        </>
      )}

      {showServer && (
        <>
          {username && onAvatarChange && (
            <ProfileAvatarEditor
              username={username}
              avatar={avatar}
              onChange={onAvatarChange}
              active={active}
            />
          )}
          <AccountRecoverySection />
          <CustomEmojisSection trusted={trusted} scope={scope === "server" ? "server" : "all"} />
        </>
      )}

      {showApp && (
        <>
          <Section label="Sounds">
            <Toggle
              label="join/leave tone"
              checked={settings.joinSound}
              onChange={(v) => update({ joinSound: v })}
              className="-mx-2"
            />
            <Toggle
              label="ringing"
              checked={settings.ringSound}
              onChange={(v) => update({ ringSound: v })}
              className="-mx-2"
            />
          </Section>

          <Section label="Voice activation">
            <div className="flex items-center gap-2">
              <Level
                meter={meter}
                threshold={settings.gateThreshold}
                active={meterActive}
                className="min-w-0 flex-1"
              />
              {!live && (
                <Button
                  size="sm"
                  variant={testingMic ? "secondary" : "ghost"}
                  onClick={() => setTestingMic((v) => !v)}
                >
                  {testingMic ? "stop test" : "test mic"}
                </Button>
              )}
            </div>
            <Slider
              min={minDb}
              max={maxDb}
              step={1}
              value={settings.gateThreshold}
              label="voice activation threshold"
              onChange={(v) => update({ gateThreshold: v })}
            />
            <p className="text-xs text-faint">
              transmits above{" "}
              <span className="font-mono tabular-nums">{settings.gateThreshold} dB</span>
            </p>
          </Section>

          <Section label="Devices">
            <Field label="microphone">
              <Select
                value={settings.micDeviceId}
                onChange={(v) => update({ micDeviceId: v })}
                options={[
                  { value: "", label: "system default" },
                  ...mics.map((d) => ({ value: d.deviceId, label: d.label || "microphone" })),
                ]}
              />
            </Field>
            <Field label="speaker">
              <Select
                value={settings.speakerDeviceId}
                onChange={(v) => update({ speakerDeviceId: v })}
                options={[
                  { value: "", label: "system default" },
                  ...speakers.map((d) => ({ value: d.deviceId, label: d.label || "speaker" })),
                ]}
              />
            </Field>
          </Section>

          <Section label="Quality">
            <Field label="audio">
              <Select
                value={settings.audioPreset}
                onChange={(v) => update({ audioPreset: v as AudioPresetName })}
                options={audioPresets}
              />
            </Field>
            <Field label="screen share">
              <Select
                value={settings.screenShareQuality}
                onChange={(v) => update({ screenShareQuality: v as ScreenShareQuality })}
                options={[
                  { value: "720p", label: "720p · 30 fps" },
                  { value: "1080p", label: "1080p · 30 fps" },
                ]}
              />
            </Field>
          </Section>

          <Section label="Microphone processing">
            <Toggle
              label="echo cancellation"
              checked={settings.echoCancellation}
              onChange={(v) => update({ echoCancellation: v })}
              className="-mx-2"
            />
            <Toggle
              label="noise suppression"
              checked={settings.noiseSuppression}
              onChange={(v) => update({ noiseSuppression: v })}
              className="-mx-2"
            />
            <Toggle
              label="auto gain"
              checked={settings.autoGainControl}
              onChange={(v) => update({ autoGainControl: v })}
              className="-mx-2"
            />
            <Toggle
              label="voice isolation"
              checked={settings.voiceIsolation}
              onChange={(v) => update({ voiceIsolation: v })}
              className="-mx-2"
            />
          </Section>
        </>
      )}
    </div>
  );
}

function ColorField({
  token,
  mode,
  preset,
  override,
  onChange,
}: {
  token: Token;
  mode: Mode;
  preset: PresetId;
  override?: string;
  onChange: (color: string) => void;
}) {
  const [value, setValue] = useState(() => effective(token));
  useEffect(() => setValue(effective(token)), [token, override, mode, preset]);
  return (
    <label className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-raised">
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="size-7 shrink-0 cursor-pointer rounded border border-line bg-transparent p-0"
      />
      <span className="min-w-0 flex-1 truncate">{tokenLabels[token]}</span>
      <span className="text-xs text-faint">{override ? "custom" : "palette"}</span>
    </label>
  );
}

function Level({
  meter,
  threshold,
  active,
  className,
}: {
  meter: () => number;
  threshold: number;
  active: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) {
      if (ref.current) ref.current.style.width = "0%";
      return;
    }
    let raf = 0;
    const tick = () => {
      if (ref.current) ref.current.style.width = `${dbPct(meter())}%`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [meter, active]);

  return (
    <div
      className={cn(
        "relative h-2 overflow-hidden rounded-md border border-line bg-surface",
        className,
      )}
    >
      <div ref={ref} className="h-full bg-accent/70" />
      <div className="absolute inset-y-0 w-0.5 bg-fg/60" style={{ left: `${dbPct(threshold)}%` }} />
    </div>
  );
}

function SchemePicker({ current, onPick }: { current?: string; onPick: (s: Scheme) => void }) {
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const names = useMemo(() => schemes.map((s) => s.n), [schemes]);

  function load() {
    if (!schemes.length) {
      import("../lib/schemes.json").then((m) => setSchemes(m.default as Scheme[]));
    }
  }

  return (
    <Combobox
      items={names}
      value={current ?? null}
      autoHighlight
      onOpenChange={(open) => {
        if (open) load();
      }}
      onValueChange={(next) => {
        if (typeof next !== "string") return;
        const hit = schemes.find((s) => s.n === next);
        if (hit) onPick(hit);
      }}
    >
      <div className="relative flex items-center">
        <ComboboxInput
          placeholder="search schemes…"
          autoComplete="off"
          spellCheck={false}
          onFocus={load}
          className="input input-md pr-9"
        />
        <ComboboxTrigger
          aria-label="show schemes"
          className="absolute right-1 inline-flex size-7 items-center justify-center rounded text-faint hover:text-fg"
        >
          <ChevronDown size={14} aria-hidden="true" />
        </ComboboxTrigger>
      </div>
      <ComboboxContent sideOffset={4} collisionPadding={8} className="select-content">
        <ComboboxEmpty className="hidden px-2.5 py-2 text-xs text-faint data-empty:block">
          no matching schemes
        </ComboboxEmpty>
        <ComboboxList>
          {(state) =>
            (state.items as string[]).map((name) => (
              <ComboboxItem key={name} value={name} label={name} className="select-item">
                <span className="min-w-0 truncate">{name}</span>
                <ComboboxItemIndicator className="shrink-0 text-accent">
                  <Check size={14} aria-hidden="true" />
                </ComboboxItemIndicator>
              </ComboboxItem>
            ))
          }
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

function CustomEmojisSection({ trusted, scope }: { trusted: boolean; scope: "all" | "server" }) {
  const server = useOptionalServer();
  const { enabled, custom, add, remove } = useEmojis();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!server) return null;
  if (!enabled || (!trusted && custom.length === 0)) {
    if (scope === "server") {
      return (
        <Section label="Custom emojis">
          <p className="text-xs text-faint">no custom emojis on this server</p>
        </Section>
      );
    }
    return null;
  }

  const client = server;

  async function submit() {
    const clean = name
      .trim()
      .toLowerCase()
      .replace(/^:+|:+$/g, "");
    if (!clean || !file) return;
    setBusy(true);
    try {
      const created = await client.uploadEmoji(clean, file);
      add(created);
      setName("");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      toastInfo(`added :${created.name}:`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not upload emoji");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(emojiName: string) {
    try {
      await client.deleteEmoji(emojiName);
      remove(emojiName);
      toastInfo(`removed :${emojiName}:`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not delete emoji");
    }
  }

  return (
    <Section label="Custom emojis">
      {trusted && (
        <div className="flex flex-wrap items-center gap-2 pb-2">
          <TextInput
            value={name}
            onValueChange={setName}
            placeholder="shortcode (e.g. shipit)"
            aria-label="emoji shortcode"
            className="min-w-40 flex-1 font-mono"
          />
          <input
            ref={fileRef}
            type="file"
            aria-label="emoji image"
            accept="image/png,image/gif,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f && !name.trim()) {
                setName(
                  f.name
                    .replace(/\.[^.]+$/, "")
                    .toLowerCase()
                    .replace(/[^a-z0-9_-]+/g, "_"),
                );
              }
            }}
          />
          <Button size="md" variant="secondary" onClick={() => fileRef.current?.click()}>
            <Upload />{" "}
            <span className="max-w-48 truncate">{file ? file.name : "choose image"}</span>
          </Button>
          <Button
            size="md"
            variant="primary"
            disabled={busy || !name.trim() || !file}
            onClick={submit}
          >
            add
          </Button>
        </div>
      )}
      {custom.length === 0 ? (
        <p className="text-xs text-faint">no custom emojis yet</p>
      ) : (
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {custom.map((e) => (
            <div
              key={e.name}
              className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs"
            >
              <img
                src={client.mediaUrl(e.url)}
                alt={`:${e.name}:`}
                className="size-5 shrink-0 object-contain"
              />
              <span className="min-w-0 flex-1 truncate font-mono font-medium">:{e.name}:</span>
              <span className="text-xs text-faint">{e.source}</span>
              {trusted && e.source === "upload" && (
                <IconButton
                  label={`delete :${e.name}:`}
                  size="sm"
                  className="size-6 text-faint hover:text-danger"
                  onClick={() => handleDelete(e.name)}
                >
                  <Trash2 size={13} />
                </IconButton>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

type RecoveryConfirmAction =
  | { kind: "none" }
  | { kind: "rotate-code" }
  | { kind: "save-email"; email: string }
  | { kind: "clear-email" };

function formatRecoveryDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function AccountRecoverySection() {
  const server = useOptionalServer();
  const [data, setData] = useState<RecoverySettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [emailDraft, setEmailDraft] = useState("");
  const [revealedCode, setRevealedCode] = useState<string | null>(null);
  const [pending, setPending] = useState<RecoveryConfirmAction>({ kind: "none" });
  const [password, setPassword] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!server) return;
    let alive = true;
    setData(null);
    setLoadError("");
    setRevealedCode(null);
    setPending({ kind: "none" });
    setPassword("");
    setActionError("");
    server
      .api<RecoverySettings>("/me/recovery")
      .then((res) => {
        if (!alive) return;
        setData(res);
        setEmailDraft(res.email);
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : "could not load recovery settings");
      });
    return () => {
      alive = false;
    };
  }, [server]);

  if (!server) return null;

  const client = server;

  function beginAction(next: RecoveryConfirmAction) {
    setPending(next);
    setPassword("");
    setActionError("");
  }

  function cancelAction() {
    setPending({ kind: "none" });
    setPassword("");
    setActionError("");
  }

  async function confirmAction(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || pending.kind === "none") return;
    setActionError("");
    setBusy(true);
    try {
      if (pending.kind === "rotate-code") {
        const res = await client.api<{ code: string; createdAt: number }>("/me/recovery/code", {
          method: "POST",
          body: JSON.stringify({ password }),
        });
        setRevealedCode(res.code);
        setData((prev) =>
          prev
            ? { ...prev, hasRecoveryCode: true, recoveryCodeCreatedAt: res.createdAt }
            : {
                hasRecoveryCode: true,
                recoveryCodeCreatedAt: res.createdAt,
                email: "",
                emailEnabled: false,
              },
        );
        cancelAction();
        toastInfo("recovery code generated");
        return;
      }
      const nextEmail = pending.kind === "clear-email" ? "" : pending.email;
      const res = await client.api<{ email: string }>("/me/recovery/email", {
        method: "PUT",
        body: JSON.stringify({ email: nextEmail, password }),
      });
      setData((prev) => (prev ? { ...prev, email: res.email } : prev));
      setEmailDraft(res.email);
      cancelAction();
      toastInfo(res.email ? "recovery email saved" : "recovery email removed");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "request failed");
    } finally {
      setBusy(false);
    }
  }

  async function copyCode() {
    if (!revealedCode) return;
    try {
      await navigator.clipboard.writeText(revealedCode);
      toastInfo("recovery code copied");
    } catch {
      toast("could not copy recovery code");
    }
  }

  const trimmedDraft = emailDraft.trim();
  const savedEmail = data?.email ?? "";
  const emailChanged = trimmedDraft !== savedEmail;

  const confirmLabel =
    pending.kind === "rotate-code"
      ? data?.hasRecoveryCode
        ? "rotate code"
        : "generate code"
      : pending.kind === "clear-email"
        ? "remove email"
        : "save email";

  return (
    <Section label="Account recovery">
      {loadError ? (
        <p className="text-xs text-danger">{loadError}</p>
      ) : !data ? (
        <p className="text-xs text-faint">loading…</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm text-fg">recovery code</div>
                <p className="text-xs text-faint">
                  {data.hasRecoveryCode
                    ? data.recoveryCodeCreatedAt
                      ? `set on ${formatRecoveryDate(data.recoveryCodeCreatedAt)}`
                      : "active"
                    : "not set"}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => beginAction({ kind: "rotate-code" })}
              >
                {data.hasRecoveryCode ? "rotate" : "generate"}
              </Button>
            </div>
            {revealedCode && (
              <div className="space-y-2 rounded-md border border-line bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <code className="min-w-0 select-all break-all font-mono text-sm tracking-wide text-fg">
                    {revealedCode}
                  </code>
                  <Button size="sm" variant="secondary" onClick={copyCode} className="shrink-0">
                    <Copy size={13} aria-hidden="true" /> copy
                  </Button>
                </div>
                <p className="text-xs text-muted">
                  save this code somewhere safe. it will not be shown again, and using it clears it.
                </p>
              </div>
            )}
          </div>

          {data.emailEnabled && (
            <Field label="recovery email" hint="optional, used only to recover your account">
              <div className="flex flex-wrap items-center gap-2">
                <TextInput
                  type="email"
                  value={emailDraft}
                  onValueChange={setEmailDraft}
                  placeholder="you@example.com"
                  autoComplete="email"
                  disabled={busy}
                  className="min-w-48 flex-1"
                />
                <Button
                  size="md"
                  variant="secondary"
                  disabled={busy || !emailChanged || trimmedDraft === ""}
                  onClick={() => beginAction({ kind: "save-email", email: trimmedDraft })}
                >
                  save
                </Button>
                {savedEmail !== "" && (
                  <Button
                    size="md"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => beginAction({ kind: "clear-email" })}
                  >
                    remove
                  </Button>
                )}
              </div>
            </Field>
          )}

          {pending.kind !== "none" && (
            <form
              onSubmit={confirmAction}
              className="space-y-2 rounded-md border border-line bg-surface p-3"
            >
              <p className="text-xs text-muted">enter your current password to {confirmLabel}.</p>
              <div className="flex flex-wrap items-center gap-2">
                <TextInput
                  type="password"
                  value={password}
                  onValueChange={setPassword}
                  placeholder="current password"
                  autoComplete="current-password"
                  autoFocus
                  disabled={busy}
                  className="min-w-44 flex-1"
                />
                <Button
                  size="md"
                  variant={pending.kind === "clear-email" ? "danger" : "primary"}
                  type="submit"
                  disabled={busy || !password}
                >
                  {busy ? "saving…" : confirmLabel}
                </Button>
                <Button size="md" variant="ghost" disabled={busy} onClick={cancelAction}>
                  cancel
                </Button>
              </div>
              {actionError && <p className="text-xs text-danger">{actionError}</p>}
            </form>
          )}
        </div>
      )}
    </Section>
  );
}
