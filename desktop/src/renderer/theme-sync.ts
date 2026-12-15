import type { DesktopTheme } from "../shared/ipc";

const CACHE_KEY = "irvc.desktop.theme";

export function applyTheme(theme: DesktopTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme.dark);
  root.classList.toggle("light", !theme.dark);
  root.style.setProperty("--bg", theme.tokens.bg);
  root.style.setProperty("--surface", theme.tokens.surface);
  root.style.setProperty("--raised", theme.tokens.raised);
  root.style.setProperty("--fg", theme.tokens.fg);
  root.style.setProperty("--muted", theme.tokens.muted);
  root.style.setProperty("--faint", theme.tokens.faint);
  root.style.setProperty("--line", theme.tokens.line);
  root.style.setProperty("--accent", theme.tokens.accent);
  root.style.setProperty("--accent-fg", theme.tokens.accentFg);
  root.style.setProperty("--danger", theme.tokens.danger);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(theme));
  } catch {}
}

export function applyCachedTheme(): void {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as DesktopTheme;
    if (
      parsed &&
      typeof parsed.dark === "boolean" &&
      parsed.tokens &&
      typeof parsed.tokens.bg === "string"
    ) {
      applyTheme(parsed);
    }
  } catch {}
}
