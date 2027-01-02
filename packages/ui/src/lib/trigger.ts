export interface TriggerRule {
  char: string;
  pattern: RegExp;
  maxLength?: number;
}

export interface TriggerMatch {
  trigger: string;
  start: number;
  end: number;
  query: string;
}

export interface DismissedTrigger {
  trigger: string;
  start: number;
}

const fullWidthMap: Record<string, string> = {
  "\uFF20": "@",
  "\uFF1A": ":",
};

function normalizeChar(ch: string): string {
  return fullWidthMap[ch] ?? ch;
}

const boundaryOpeners = new Set(["(", "[", "{", '"', "'"]);

function isBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  return /\s/.test(prev) || boundaryOpeners.has(prev);
}

export function findActiveTrigger(
  value: string,
  caret: number,
  rules: TriggerRule[],
): TriggerMatch | null {
  if (rules.length === 0 || caret <= 0 || caret > value.length) return null;
  let maxLookbehind = 0;
  for (const r of rules) {
    maxLookbehind = Math.max(maxLookbehind, (r.maxLength ?? 64) + 1);
  }
  const stop = Math.max(0, caret - maxLookbehind - 1);
  for (let i = caret - 1; i >= stop; i--) {
    const raw = value[i];
    const ch = normalizeChar(raw);
    for (const rule of rules) {
      if (ch !== rule.char) continue;
      if (!isBoundary(value, i)) continue;
      const query = value.slice(i + 1, caret);
      const limit = rule.maxLength ?? 64;
      if (query.length > limit) continue;
      let valid = true;
      for (const qch of query) {
        if (/\s/.test(qch) || !rule.pattern.test(qch)) {
          valid = false;
          break;
        }
      }
      if (valid) {
        return {
          trigger: rule.char,
          start: i,
          end: caret,
          query,
        };
      }
    }
    if (/\s/.test(raw)) break;
    if (!rules.some((r) => r.pattern.test(raw) || normalizeChar(raw) === r.char)) {
      break;
    }
  }
  return null;
}

export function isDismissedMatch(
  match: TriggerMatch | null,
  dismissed: DismissedTrigger | null,
): boolean {
  if (!match || !dismissed) return false;
  return match.trigger === dismissed.trigger && match.start === dismissed.start;
}

export function applyTriggerReplacement(
  value: string,
  match: TriggerMatch,
  token: string,
): { value: string; caret: number } {
  const before = value.slice(0, match.start);
  const after = value.slice(match.end);
  const trailing = after.startsWith(" ") ? "" : " ";
  const next = `${before}${token}${trailing}${after}`;
  return {
    value: next,
    caret: match.start + token.length + 1,
  };
}
