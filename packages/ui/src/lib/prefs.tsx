import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Scheme } from "./scheme";
import { useSettings, type Settings, type SettingsPatch } from "./settings";
import { useTheme, type Mode, type PresetId, type ThemePrefs, type Token } from "./theme";

export interface AppTheme {
  prefs: ThemePrefs;
  chosen: boolean;
  replace: (prefs: ThemePrefs) => void;
  reset: () => void;
  setMode: (mode: Mode) => void;
  setPreset: (preset: PresetId) => void;
  setToken: (token: Token, color: string) => void;
  setScheme: (scheme: Scheme) => void;
  setSkittles: (skittles: boolean) => void;
}

export interface AppSettings {
  settings: Settings;
  update: (patch: SettingsPatch) => void;
}

const AppThemeContext = createContext<AppTheme | null>(null);
const AppSettingsContext = createContext<AppSettings | null>(null);

export function AppPrefsProvider({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const settings = useSettings();

  const themeValue = useMemo<AppTheme>(
    () => ({
      prefs: theme.prefs,
      chosen: theme.chosen,
      replace: theme.replace,
      reset: theme.reset,
      setMode: theme.setMode,
      setPreset: theme.setPreset,
      setToken: theme.setToken,
      setScheme: theme.setScheme,
      setSkittles: theme.setSkittles,
    }),
    [
      theme.prefs,
      theme.chosen,
      theme.replace,
      theme.reset,
      theme.setMode,
      theme.setPreset,
      theme.setToken,
      theme.setScheme,
      theme.setSkittles,
    ],
  );

  const settingsValue = useMemo<AppSettings>(
    () => ({
      settings: settings.settings,
      update: settings.update,
    }),
    [settings.settings, settings.update],
  );

  return (
    <AppThemeContext.Provider value={themeValue}>
      <AppSettingsContext.Provider value={settingsValue}>{children}</AppSettingsContext.Provider>
    </AppThemeContext.Provider>
  );
}

export function useAppTheme(): AppTheme {
  const ctx = useContext(AppThemeContext);
  if (!ctx) throw new Error("useAppTheme must be used within an AppPrefsProvider");
  return ctx;
}

export function useAppSettings(): AppSettings {
  const ctx = useContext(AppSettingsContext);
  if (!ctx) throw new Error("useAppSettings must be used within an AppPrefsProvider");
  return ctx;
}
