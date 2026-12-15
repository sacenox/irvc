import { useCallback, useEffect, useRef, useState } from "react";
import { useServer } from "./server";
import { toast } from "./toast";
import type { ThreadItem, ThreadPage } from "./types";

export const DEFAULT_THREAD_WIDTH = 384;
export const MIN_THREAD_WIDTH = 280;
export const MAX_THREAD_WIDTH = 760;
export const MIN_MAIN_WIDTH = 320;

const defaultThreadWidthKey = "irvc.threadWidth";

export function clampThreadWidth(width: number, containerWidth?: number): number {
  const maxByContainer =
    containerWidth && containerWidth > 0
      ? Math.max(MIN_THREAD_WIDTH, containerWidth - MIN_MAIN_WIDTH)
      : MAX_THREAD_WIDTH;
  const maxWidth = Math.min(MAX_THREAD_WIDTH, maxByContainer);
  return Math.round(Math.min(maxWidth, Math.max(MIN_THREAD_WIDTH, width)));
}

export function loadThreadWidth(storageKey = defaultThreadWidthKey): number {
  try {
    const parsed = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(parsed) && parsed > 0) return clampThreadWidth(parsed);
  } catch {}
  return DEFAULT_THREAD_WIDTH;
}

export function saveThreadWidth(width: number, storageKey = defaultThreadWidthKey) {
  try {
    localStorage.setItem(storageKey, String(clampThreadWidth(width)));
  } catch {}
}

function threadsPath(channelId: string, before?: number) {
  const params = new URLSearchParams();
  if (channelId && channelId !== "all") params.set("channel", channelId);
  if (before !== undefined) params.set("before", String(before));
  const qs = params.toString();
  return qs ? `/threads?${qs}` : "/threads";
}

export function useThreads(active: boolean) {
  const server = useServer();
  const [channelId, setChannelId] = useState("all");
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const seq = useRef(0);
  const channelRef = useRef(channelId);
  channelRef.current = channelId;

  const fetchList = useCallback(
    async (ch: string) => {
      const id = ++seq.current;
      setLoading(true);
      try {
        const page = await server.api<ThreadPage>(threadsPath(ch));
        if (seq.current !== id) return;
        setThreads(page.threads);
        setHasMore(page.hasMore);
      } catch (e) {
        if (seq.current !== id) return;
        toast((e as Error).message);
      } finally {
        if (seq.current === id) setLoading(false);
      }
    },
    [server],
  );

  useEffect(() => {
    if (!active) {
      seq.current++;
      return;
    }
    void fetchList(channelId);
  }, [active, channelId, fetchList]);

  const refresh = useCallback(() => {
    void fetchList(channelRef.current);
  }, [fetchList]);

  const loadOlder = useCallback(async () => {
    const last = threads[threads.length - 1]?.lastReplyId;
    if (last === undefined || loadingMore || !hasMore) return;
    const id = seq.current;
    setLoadingMore(true);
    try {
      const older = await server.api<ThreadPage>(threadsPath(channelRef.current, last));
      if (seq.current !== id) return;
      setThreads((prev) =>
        prev[prev.length - 1]?.lastReplyId === last ? [...prev, ...older.threads] : prev,
      );
      setHasMore(older.hasMore);
    } catch (e) {
      if (seq.current === id) toast((e as Error).message);
    } finally {
      if (seq.current === id) setLoadingMore(false);
    }
  }, [threads, loadingMore, hasMore, server]);

  return {
    channelId,
    setChannelId,
    threads,
    hasMore,
    loading,
    loadingMore,
    refresh,
    loadOlder,
  };
}

export function useChannelThreads(channelId: number | null, active: boolean) {
  const server = useServer();
  const [threads, setThreads] = useState<ThreadItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const seq = useRef(0);
  const channelRef = useRef(channelId);
  channelRef.current = channelId;

  const fetchList = useCallback(
    async (chId: number) => {
      const id = ++seq.current;
      setLoading(true);
      try {
        const page = await server.api<ThreadPage>(`/channels/${chId}/threads`);
        if (seq.current !== id) return;
        setThreads(page.threads);
        setHasMore(page.hasMore);
      } catch (e) {
        if (seq.current !== id) return;
        toast((e as Error).message);
      } finally {
        if (seq.current === id) setLoading(false);
      }
    },
    [server],
  );

  useEffect(() => {
    if (!active || channelId === null) {
      seq.current++;
      setThreads([]);
      setHasMore(false);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    void fetchList(channelId);
  }, [active, channelId, fetchList]);

  const refresh = useCallback(() => {
    const chId = channelRef.current;
    if (chId !== null) void fetchList(chId);
  }, [fetchList]);

  const loadOlder = useCallback(async () => {
    const chId = channelRef.current;
    const last = threads[threads.length - 1]?.lastReplyId;
    if (chId === null || last === undefined || loadingMore || !hasMore) return;
    const id = seq.current;
    setLoadingMore(true);
    try {
      const older = await server.api<ThreadPage>(`/channels/${chId}/threads?before=${last}`);
      if (seq.current !== id) return;
      setThreads((prev) =>
        prev[prev.length - 1]?.lastReplyId === last ? [...prev, ...older.threads] : prev,
      );
      setHasMore(older.hasMore);
    } catch (e) {
      if (seq.current === id) toast((e as Error).message);
    } finally {
      if (seq.current === id) setLoadingMore(false);
    }
  }, [threads, loadingMore, hasMore, server]);

  return {
    threads,
    hasMore,
    loading,
    loadingMore,
    refresh,
    loadOlder,
  };
}
