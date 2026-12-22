import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { nicotine, tuxedo } from "./fruit";
import { SKITTLES, isDark, schemeColors, skittlesPalette, toPalette, type Scheme } from "./scheme";

export type Mode = "light" | "dark";

export const TOKENS = [
  "bg",
  "surface",
  "raised",
  "fg",
  "muted",
  "faint",
  "line",
  "accent",
  "accentFg",
  "danger",
] as const;

export type Token = (typeof TOKENS)[number];

export const tokenLabels: Record<Token, string> = {
  bg: "background",
  surface: "sidebar",
  raised: "panels & inputs",
  fg: "text",
  muted: "muted text",
  faint: "faint text",
  line: "borders",
  accent: "accent",
  accentFg: "text on accent",
  danger: "danger",
};

export const presets = [
  { id: "tuxedo", label: "tuxedo" },
  { id: "nicotine", label: "80s nicotine" },
  { id: "custom", label: "custom" },
] as const;

export type PresetId = (typeof presets)[number]["id"];
export type BasePreset = Exclude<PresetId, "custom">;

const builtin: Record<BasePreset, Record<Mode, Scheme>> = { nicotine, tuxedo };

export interface ThemePrefs {
  mode: Mode;
  preset: PresetId;
  base: BasePreset;
  overrides: Record<Mode, Partial<Record<Token, string>>>;
  scheme: { name: string; colors: string[] } | null;
  skittles: boolean;
}

const key = "irvc.theme";

export const defaultPrefs: ThemePrefs = {
  mode: "light",
  preset: "tuxedo",
  base: "tuxedo",
  overrides: { light: {}, dark: {} },
  scheme: null,
  skittles: false,
};

const systemMode = (): Mode =>
  matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

const cssVar = (t: Token) => "--" + t.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

export function loadPrefs(): ThemePrefs {
  let raw: unknown;
  try {
    raw = JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    raw = localStorage.getItem(key);
  }
  if (raw === "light" || raw === "dark") return { ...defaultPrefs, mode: raw };
  if (presets.some((p) => p.id === raw))
    return { ...defaultPrefs, mode: systemMode(), preset: raw as PresetId };
  if (!raw || typeof raw !== "object") return { ...defaultPrefs, mode: systemMode() };
  return parsePrefs(raw as Partial<ThemePrefs>);
}

const isColor = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value);

const parseOverrides = (raw?: Partial<Record<Token, string>>) =>
  Object.fromEntries(TOKENS.filter((t) => isColor(raw?.[t])).map((t) => [t, raw![t]]));

export function parsePrefs(p: Partial<ThemePrefs>): ThemePrefs {
  const mode: Mode = p.mode === "light" || p.mode === "dark" ? p.mode : systemMode();
  const overrides = {
    light: parseOverrides(p.overrides?.light),
    dark: parseOverrides(p.overrides?.dark),
  };
  let preset: PresetId = presets.some((x) => x.id === p.preset)
    ? (p.preset as PresetId)
    : defaultPrefs.preset;
  let base: BasePreset = p.base === "tuxedo" || p.base === "nicotine" ? p.base : defaultPrefs.base;
  if (preset !== "custom" && Object.keys(overrides[mode]).length > 0) {
    base = preset;
    preset = "custom";
  }
  return {
    mode,
    preset,
    base,
    overrides,
    scheme:
      p.scheme?.name && Array.isArray(p.scheme.colors) && p.scheme.colors.every(isColor)
        ? { name: p.scheme.name, colors: p.scheme.colors }
        : null,
    skittles: p.skittles === true,
  };
}

const basePalette = (p: ThemePrefs): BasePreset => (p.preset === "custom" ? p.base : p.preset);

const palette = (p: ThemePrefs) => toPalette(builtin[basePalette(p)][p.mode]);

export function applyTheme(prefs: ThemePrefs) {
  const el = document.documentElement;
  el.classList.toggle("dark", prefs.mode === "dark");
  const p = palette(prefs);
  const over = prefs.preset === "custom" ? prefs.overrides[prefs.mode] : {};
  for (const t of TOKENS) el.style.setProperty(cssVar(t), over[t] ?? p[t]);
  const colors = prefs.skittles
    ? skittlesPalette(prefs.scheme?.colors, p.bg, p.fg, basePalette(prefs))
    : [];
  for (let i = 0; i < SKITTLES; i++) {
    if (colors[i]) el.style.setProperty(`--user-${i}`, colors[i]);
    else el.style.removeProperty(`--user-${i}`);
  }
}

export function effective(t: Token): string {
  return getComputedStyle(document.documentElement).getPropertyValue(cssVar(t)).trim();
}

export function useTheme() {
  const [prefs, setPrefs] = useState<ThemePrefs>(loadPrefs);
  const persisted = useRef(localStorage.getItem(key) !== null);

  useLayoutEffect(() => {
    applyTheme(prefs);
    if (persisted.current) {
      localStorage.setItem(key, JSON.stringify(prefs));
    }
  }, [prefs]);

  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () =>
      setPrefs((p) => (persisted.current ? p : { ...p, mode: mq.matches ? "dark" : "light" }));
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const commit = useCallback((fn: (p: ThemePrefs) => ThemePrefs) => {
    persisted.current = true;
    setPrefs(fn);
  }, []);

  const setMode = useCallback((mode: Mode) => commit((p) => ({ ...p, mode })), [commit]);
  const setPreset = useCallback(
    (preset: PresetId) =>
      commit((p) => {
        if (preset === p.preset) return p;
        const base = preset === "custom" ? basePalette(p) : p.base;
        return { ...p, preset, base, scheme: null, overrides: { light: {}, dark: {} } };
      }),
    [commit],
  );
  const setToken = useCallback(
    (t: Token, color: string) =>
      commit((p) => ({
        ...p,
        overrides: { ...p.overrides, [p.mode]: { ...p.overrides[p.mode], [t]: color } },
      })),
    [commit],
  );
  const setScheme = useCallback(
    (s: Scheme) =>
      commit((p) => {
        const mode: Mode = isDark(s) ? "dark" : "light";
        return {
          ...p,
          mode,
          preset: "custom",
          base: basePalette(p),
          scheme: { name: s.n, colors: schemeColors(s) },
          overrides: { ...p.overrides, [mode]: toPalette(s) },
        };
      }),
    [commit],
  );
  const setSkittles = useCallback(
    (skittles: boolean) => commit((p) => ({ ...p, skittles })),
    [commit],
  );
  const replace = useCallback((next: ThemePrefs) => commit(() => parsePrefs(next)), [commit]);
  const reset = useCallback(() => {
    persisted.current = false;
    localStorage.removeItem(key);
    setPrefs({ ...defaultPrefs, mode: systemMode() });
  }, []);
  const chosen = persisted.current;

  return { prefs, chosen, replace, reset, setMode, setPreset, setToken, setScheme, setSkittles };
}
