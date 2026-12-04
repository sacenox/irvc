import { useSyncExternalStore } from "react";
import { cn } from "cn";

const timeOpts: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
};

let now = Date.now();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(fn: () => void) {
  subs.add(fn);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      subs.forEach((f) => f());
    }, 60_000);
  }
  return () => {
    subs.delete(fn);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function formatTime(ts: number, nowMs: number) {
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString([], timeOpts);
  const today = new Date(nowMs);
  const days = Math.round((startOfDay(today) - startOfDay(d)) / 86_400_000);
  if (days <= 0) return time;
  if (days === 1) return `Yesterday at ${time}`;
  if (d.getFullYear() === today.getFullYear()) {
    return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
  }
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${d.getFullYear()}, ${time}`;
}

export function Time({ ts, className }: { ts: number; className?: string }) {
  const nowMs = useSyncExternalStore(subscribe, () => now);
  return (
    <time
      className={cn("font-mono tabular-nums", className)}
      dateTime={new Date(ts * 1000).toISOString()}
      title={new Date(ts * 1000).toLocaleString()}
    >
      {formatTime(ts, nowMs)}
    </time>
  );
}

export const dayKey = (ts: number) => {
  const d = new Date(ts * 1000);
  return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate();
};

export const formatDay = (ts: number) =>
  new Date(ts * 1000).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
