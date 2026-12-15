import type { DesktopTheme, ThemeTokens } from "../shared/ipc";

const NICOTINE_DARK: ThemeTokens = {
  bg: "#0b0906",
  surface: "#15120d",
  raised: "#1d1912",
  fg: "#d8b98f",
  muted: "#907b5f",
  faint: "#5d4f3d",
  line: "#30291f",
  accent: "#ffcc55",
  accentFg: "#0b0906",
  danger: "#e0715a",
};

const NICOTINE_LIGHT: ThemeTokens = {
  bg: "#f6efe2",
  surface: "#ede6d8",
  raised: "#e7ded0",
  fg: "#4a3418",
  muted: "#86755f",
  faint: "#b1a491",
  line: "#d7cdbe",
  accent: "#a9791f",
  accentFg: "#f6efe2",
  danger: "#b4432f",
};

const SAFE_COLOR_RE = /^[#a-zA-Z0-9(),.%\s/+_-]{1,64}$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const RGB_COLOR_RE =
  /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/;

const TOKEN_KEYS: readonly (keyof ThemeTokens)[] = [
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
];

export const READ_THEME_SCRIPT = `(() => {
  const s = getComputedStyle(document.documentElement);
  const get = (k) => s.getPropertyValue(k).trim();
  return {
    dark: document.documentElement.classList.contains("dark"),
    tokens: {
      bg: get("--bg"),
      surface: get("--surface"),
      raised: get("--raised"),
      fg: get("--fg"),
      muted: get("--muted"),
      faint: get("--faint"),
      line: get("--line"),
      accent: get("--accent"),
      accentFg: get("--accent-fg"),
      danger: get("--danger"),
    },
  };
})()`;

export const WAIT_THEME_CHANGE_SCRIPT = `(() => new Promise((resolve) => {
  const key = Symbol.for("irvc.themeObserverCancel");
  const prev = window[key];
  if (typeof prev === "function") {
    prev();
  }
  const read = () => {
    const s = getComputedStyle(document.documentElement);
    const get = (k) => s.getPropertyValue(k).trim();
    return {
      dark: document.documentElement.classList.contains("dark"),
      tokens: {
        bg: get("--bg"),
        surface: get("--surface"),
        raised: get("--raised"),
        fg: get("--fg"),
        muted: get("--muted"),
        faint: get("--faint"),
        line: get("--line"),
        accent: get("--accent"),
        accentFg: get("--accent-fg"),
        danger: get("--danger"),
      },
    };
  };
  let settled = false;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    observer.disconnect();
    window.removeEventListener("pagehide", onUnload);
    if (window[key] === cancel) {
      delete window[key];
    }
    resolve(value);
  };
  const cancel = () => finish(null);
  const onUnload = () => finish(null);
  window[key] = cancel;
  const observer = new MutationObserver(() => finish(read()));
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "class"],
  });
  window.addEventListener("pagehide", onUnload, { once: true });
}))()`;

export function defaultTheme(dark: boolean): DesktopTheme {
  return {
    dark,
    tokens: { ...(dark ? NICOTINE_DARK : NICOTINE_LIGHT) },
  };
}

function isValidTokenValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && SAFE_COLOR_RE.test(trimmed);
}

export function parseSyncedTheme(raw: unknown): DesktopTheme | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as { dark?: unknown; tokens?: unknown };
  if (typeof candidate.dark !== "boolean") return null;
  if (!candidate.tokens || typeof candidate.tokens !== "object") return null;

  const rawTokens = candidate.tokens as Record<string, unknown>;
  const tokens: Partial<ThemeTokens> = {};
  for (const key of TOKEN_KEYS) {
    const value = rawTokens[key];
    if (!isValidTokenValue(value)) return null;
    tokens[key] = value.trim();
  }

  return {
    dark: candidate.dark,
    tokens: tokens as ThemeTokens,
  };
}

export function themesEqual(a: DesktopTheme, b: DesktopTheme): boolean {
  if (a.dark !== b.dark) return false;
  for (const key of TOKEN_KEYS) {
    if (a.tokens[key] !== b.tokens[key]) return false;
  }
  return true;
}

function clampByte(n: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(n)));
  return clamped.toString(16).padStart(2, "0");
}

export function toWindowBackgroundColor(color: string, dark: boolean): string {
  const trimmed = color.trim();
  if (HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  const rgb = RGB_COLOR_RE.exec(trimmed);
  if (rgb) {
    const r = Number.parseInt(rgb[1], 10);
    const g = Number.parseInt(rgb[2], 10);
    const b = Number.parseInt(rgb[3], 10);
    return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`;
  }
  return dark ? NICOTINE_DARK.bg : NICOTINE_LIGHT.bg;
}
