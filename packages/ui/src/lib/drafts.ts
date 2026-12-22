import { useCallback, useSyncExternalStore } from "react";

export interface Drafts {
  get: (key: string) => string;
  update: (key: string, next: (body: string) => string) => void;
  discard: (matches: (key: string) => boolean) => void;
  any: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

export function createDrafts(): Drafts {
  const bodies = new Map<string, string>();
  const listeners = new Set<() => void>();
  return {
    get: (key) => bodies.get(key) ?? "",
    update: (key, next) => {
      const body = next(bodies.get(key) ?? "");
      if (body) bodies.set(key, body);
      else bodies.delete(key);
      listeners.forEach((listener) => listener());
    },
    discard: (matches) => {
      [...bodies.keys()].filter(matches).forEach((key) => bodies.delete(key));
      listeners.forEach((listener) => listener());
    },
    any: () => [...bodies.values()].some((body) => body.trim() !== ""),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useDraft(drafts: Drafts, key: string) {
  const body = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const setBody = useCallback(
    (next: string | ((body: string) => string)) =>
      drafts.update(key, typeof next === "string" ? () => next : next),
    [drafts, key],
  );
  return [body, setBody] as const;
}
