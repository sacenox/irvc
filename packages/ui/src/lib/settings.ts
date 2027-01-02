import { useCallback, useLayoutEffect, useState } from "react";

export const MIN_FONT_SIZE = 13;
export const MAX_FONT_SIZE = 22;
export const DEFAULT_FONT_SIZE = 17;

export type FontSize = number;

export function clampFontSize(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
  }
  if (value === "default") return 16;
  if (value === "normal") return DEFAULT_FONT_SIZE;
  if (value === "large") return 19;
  return DEFAULT_FONT_SIZE;
}

export type UiFont = "figtree" | "system" | "jetbrains-mono" | "system-mono";

export type MonoFont = "jetbrains-mono" | "system-mono";

export type ScreenShareQuality = "720p" | "1080p";

export type AudioPresetName =
  | "telephone"
  | "speech"
  | "music"
  | "musicStereo"
  | "musicHighQuality"
  | "musicHighQualityStereo";

export const uiFontOptions: { value: UiFont; label: string }[] = [
  { value: "figtree", label: "Figtree" },
  { value: "system", label: "System sans" },
  { value: "jetbrains-mono", label: "JetBrains Mono" },
  { value: "system-mono", label: "System mono" },
];

export const monoFontOptions: { value: MonoFont; label: string }[] = [
  { value: "jetbrains-mono", label: "JetBrains Mono" },
  { value: "system-mono", label: "System mono" },
];

const uiFontStacks: Record<UiFont, string> = {
  figtree: '"Figtree Variable", "Figtree", ui-sans-serif, system-ui, sans-serif',
  system: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  "jetbrains-mono":
    '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  "system-mono": 'ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace',
};

const monoFontStacks: Record<MonoFont, string> = {
  "jetbrains-mono": uiFontStacks["jetbrains-mono"],
  "system-mono": uiFontStacks["system-mono"],
};

export interface Settings {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  voiceIsolation: boolean;
  audioPreset: AudioPresetName;
  micDeviceId: string;
  speakerDeviceId: string;
  deafened: boolean;
  gateThreshold: number;
  joinSound: boolean;
  typingIndicator: boolean;
  hidePreviews: boolean;
  collapsePreviews: boolean;
  ringSound: boolean;
  screenShareQuality: ScreenShareQuality;
  fontSize: FontSize;
  font: UiFont;
  monoFont: MonoFont;
  showCustomEmojis: boolean;
  emojiAutocomplete: boolean;
  showAvatars: boolean;
}

export const defaultSettings: Settings = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  voiceIsolation: false,
  audioPreset: "speech",
  micDeviceId: "",
  speakerDeviceId: "",
  deafened: false,
  gateThreshold: -60,
  joinSound: true,
  typingIndicator: true,
  hidePreviews: false,
  collapsePreviews: false,
  ringSound: true,
  screenShareQuality: "720p",
  fontSize: DEFAULT_FONT_SIZE,
  font: "figtree",
  monoFont: "jetbrains-mono",
  showCustomEmojis: true,
  emojiAutocomplete: true,
  showAvatars: false,
};

const key = "irvc.settings";

export function loadSettings(): Settings {
  try {
    const { mutedMentions, ...stored } = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<
      Settings & { mutedMentions: unknown }
    >;
    if (mutedMentions && localStorage.getItem("irvc.mutedMentions") === null) {
      localStorage.setItem("irvc.mutedMentions", JSON.stringify(mutedMentions));
    }
    return normalizeSettings(stored);
  } catch {
    return defaultSettings;
  }
}

export function normalizeSettings(raw: Partial<Settings>): Settings {
  const merged = { ...defaultSettings, ...raw };
  return {
    ...merged,
    fontSize: clampFontSize(merged.fontSize),
    font: merged.font in uiFontStacks ? merged.font : defaultSettings.font,
    monoFont: merged.monoFont in monoFontStacks ? merged.monoFont : defaultSettings.monoFont,
    showAvatars: merged.showAvatars === true,
  };
}

export function applyTypography(settings: Pick<Settings, "fontSize" | "font" | "monoFont">) {
  const root = document.documentElement.style;
  root.fontSize = `${clampFontSize(settings.fontSize)}px`;
  root.setProperty("--ui-font", uiFontStacks[settings.font]);
  root.setProperty("--mono-font", monoFontStacks[settings.monoFont]);
}

export type SettingsPatch = Partial<Settings> | ((prev: Settings) => Partial<Settings>);

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(loadSettings);

  useLayoutEffect(() => {
    localStorage.setItem(key, JSON.stringify(settings));
    applyTypography(settings);
  }, [settings]);

  const update = useCallback((patch: SettingsPatch) => {
    setSettings((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) }));
  }, []);

  return { settings, update };
}
