import { useCallback, useLayoutEffect, useState } from "react";
import type { GroupMention } from "./types";

export type FontSize = "default" | "normal" | "large";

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
  mutedMentions: Record<GroupMention, number[]>;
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
  fontSize: "normal",
  font: "figtree",
  monoFont: "jetbrains-mono",
  showCustomEmojis: true,
  emojiAutocomplete: true,
  mutedMentions: { everyone: [], here: [] },
};

const key = "irvc.settings";

const fontSizes: Record<FontSize, string> = { default: "", normal: "16px", large: "18px" };

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Settings>;
    const merged = { ...defaultSettings, ...raw };
    return {
      ...merged,
      fontSize: merged.fontSize in fontSizes ? merged.fontSize : defaultSettings.fontSize,
      font: merged.font in uiFontStacks ? merged.font : defaultSettings.font,
      monoFont: merged.monoFont in monoFontStacks ? merged.monoFont : defaultSettings.monoFont,
    };
  } catch {
    return defaultSettings;
  }
}

export function applyTypography(settings: Pick<Settings, "fontSize" | "font" | "monoFont">) {
  const root = document.documentElement.style;
  root.fontSize = fontSizes[settings.fontSize];
  root.setProperty("--ui-font", uiFontStacks[settings.font]);
  root.setProperty("--mono-font", monoFontStacks[settings.monoFont]);
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(loadSettings);

  useLayoutEffect(() => {
    localStorage.setItem(key, JSON.stringify(settings));
    applyTypography(settings);
  }, [settings]);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, []);

  return { settings, update };
}
