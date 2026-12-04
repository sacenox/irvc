import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Minus, Moon, Plus, Sun, Trash2, Upload } from "lucide-react";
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
import { Button, Field, IconButton, Section, Select, Slider, TextInput, Toggle } from "@/ui";
import { deleteEmoji, uploadEmoji } from "../lib/api";
import { useEmojis } from "../lib/emoji";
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
import { useMicPreview, type Voice } from "../lib/voice";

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

function useDevices(kind: MediaDeviceKind) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const list = await Room.getLocalDevices(kind, false).catch(() => []);
      if (alive) setDevices(list.filter((d) => d.deviceId));
    };
    refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => {
      alive = false;
      navigator.mediaDevices.removeEventListener("devicechange", refresh);
    };
  }, [kind]);
  return devices;
}

export default function SettingsView({
  settings,
  update,
  voice,
  theme,
  trusted,
}: {
  settings: Prefs;
  update: (patch: SettingsPatch) => void;
  voice: Voice;
  trusted: boolean;
  theme: {
    prefs: ThemePrefs;
    setMode: (m: Mode) => void;
    setPreset: (p: PresetId) => void;
    setToken: (t: Token, color: string) => void;
    setScheme: (s: Scheme) => void;
    setSkittles: (v: boolean) => void;
  };
}) {
  const mics = useDevices("audioinput");
  const speakers = useDevices("audiooutput");
  const preview = useMicPreview(settings, voice.status !== "live");
  const meter = voice.status === "live" ? voice.micLevel : preview;
  const { prefs, setMode, setPreset, setToken, setScheme, setSkittles } = theme;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-4 md:p-6">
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
        <div className="space-y-1.5 px-2 py-1.5">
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
        <Toggle label="skittles" checked={prefs.skittles} onChange={setSkittles} />
        <Field label="palette">
          <Select
            value={prefs.preset}
            onChange={(v) => setPreset(v as PresetId)}
            options={presets.map((p) => ({ value: p.id, label: p.label }))}
          />
        </Field>
        {prefs.preset === "custom" ? (
          <>
            <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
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
        ) : (
          <div className="mt-2 px-2">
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
        )}
      </Section>

      <Section label="Chat">
        <Toggle
          label="typing indicator"
          checked={settings.typingIndicator}
          onChange={(v) => update({ typingIndicator: v })}
        />
        <Toggle
          label="hide previews"
          checked={settings.hidePreviews}
          onChange={(v) => update({ hidePreviews: v })}
        />
        <Toggle
          label="collapse previews by default"
          checked={settings.collapsePreviews}
          disabled={settings.hidePreviews}
          onChange={(v) => update({ collapsePreviews: v })}
        />
        <Toggle
          label="render custom emojis"
          checked={settings.showCustomEmojis}
          onChange={(v) => update({ showCustomEmojis: v })}
        />
        <Toggle
          label="emoji autocomplete (:)"
          checked={settings.emojiAutocomplete}
          onChange={(v) => update({ emojiAutocomplete: v })}
        />
      </Section>

      <CustomEmojisSection trusted={trusted} />

      <Section label="Sounds">
        <Toggle
          label="join/leave tone"
          checked={settings.joinSound}
          onChange={(v) => update({ joinSound: v })}
        />
        <Toggle
          label="ringing"
          checked={settings.ringSound}
          onChange={(v) => update({ ringSound: v })}
        />
      </Section>

      <Section label="Voice activation">
        <div className="px-2">
          <Level meter={meter} threshold={settings.gateThreshold} />
        </div>
        <div className="px-2">
          <Slider
            min={minDb}
            max={maxDb}
            step={1}
            value={settings.gateThreshold}
            label="voice activation threshold"
            onChange={(v) => update({ gateThreshold: v })}
          />
        </div>
        <p className="px-2 text-xs text-faint">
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
        />
        <Toggle
          label="noise suppression"
          checked={settings.noiseSuppression}
          onChange={(v) => update({ noiseSuppression: v })}
        />
        <Toggle
          label="auto gain"
          checked={settings.autoGainControl}
          onChange={(v) => update({ autoGainControl: v })}
        />
        <Toggle
          label="voice isolation"
          checked={settings.voiceIsolation}
          onChange={(v) => update({ voiceIsolation: v })}
        />
      </Section>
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
    <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-raised">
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

function Level({ meter, threshold }: { meter: () => number; threshold: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (ref.current) ref.current.style.width = `${dbPct(meter())}%`;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [meter]);

  return (
    <div className="relative h-2 overflow-hidden rounded-md border border-line bg-surface">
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

function CustomEmojisSection({ trusted }: { trusted: boolean }) {
  const { enabled, custom, add, remove } = useEmojis();
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!enabled) return null;

  async function submit() {
    const clean = name
      .trim()
      .toLowerCase()
      .replace(/^:+|:+$/g, "");
    if (!clean || !file) return;
    setBusy(true);
    try {
      const created = await uploadEmoji(clean, file);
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
      await deleteEmoji(emojiName);
      remove(emojiName);
      toastInfo(`removed :${emojiName}:`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "could not delete emoji");
    }
  }

  return (
    <Section label="Custom emojis">
      {trusted && (
        <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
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
            <Upload /> {file ? file.name : "choose image"}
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
        <p className="px-2 text-xs text-faint">no custom emojis yet</p>
      ) : (
        <div className="grid grid-cols-1 gap-1 px-2 sm:grid-cols-2">
          {custom.map((e) => (
            <div
              key={e.name}
              className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs"
            >
              <img src={e.url} alt={`:${e.name}:`} className="size-5 shrink-0 object-contain" />
              <span className="min-w-0 flex-1 truncate font-mono font-medium">:{e.name}:</span>
              <span className="text-[11px] text-faint">{e.source}</span>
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
