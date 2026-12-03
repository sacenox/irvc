import { useCallback, useEffect, useState } from "react";
import type { GroupMention } from "./types";

export type FontSize = "default" | "normal" | "large";

export type ScreenShareQuality = "720p" | "1080p";

export type AudioPresetName =
  | "telephone"
  | "speech"
  | "music"
  | "musicStereo"
  | "musicHighQuality"
  | "musicHighQualityStereo";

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
  showCustomEmojis: true,
  emojiAutocomplete: true,
  mutedMentions: { everyone: [], here: [] },
};

const key = "irvc.settings";

const fontSizes: Record<FontSize, string> = { default: "", normal: "16px", large: "18px" };

function load(): Settings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return defaultSettings;
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(load);

  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(settings));
    document.documentElement.style.fontSize = fontSizes[settings.fontSize];
  }, [settings]);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, []);

  return { settings, update };
}
