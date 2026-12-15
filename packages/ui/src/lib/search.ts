import { useCallback, useEffect, useRef, useState } from "react";
import { useServer } from "./server";
import { toast } from "./toast";
import type { Message, SearchPage, SearchResult } from "./types";

const debounceMs = 200;

function searchPath(query: string, channelId: string, author: string, before?: number) {
  const params = new URLSearchParams();
  const q = query.trim();
  if (q) params.set("q", q);
  if (channelId && channelId !== "all") params.set("channel", channelId);
  if (author && author !== "all") params.set("author", author);
  if (before !== undefined) params.set("before", String(before));
  return `/search?${params.toString()}`;
}

export function useSearch() {
  const server = useServer();
  const [query, setQuery] = useState("");
  const [channelId, setChannelId] = useState("all");
  const [author, setAuthor] = useState("all");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searched, setSearched] = useState(false);
  const seq = useRef(0);
  const timer = useRef<number | null>(null);

  const hasFilter = query.trim() !== "" || channelId !== "all" || author !== "all";

  const run = useCallback(
    async (q: string, ch: string, who: string) => {
      const id = ++seq.current;
      const active = q.trim() !== "" || ch !== "all" || who !== "all";
      if (!active) {
        setResults([]);
        setHasMore(false);
        setLoading(false);
        setLoadingMore(false);
        setSearched(false);
        return;
      }
      setLoading(true);
      try {
        const page = await server.api<SearchPage>(searchPath(q, ch, who));
        if (seq.current !== id) return;
        setResults(page.results);
        setHasMore(page.hasMore);
        setSearched(true);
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
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (!hasFilter) {
      seq.current++;
      setResults([]);
      setHasMore(false);
      setLoading(false);
      setLoadingMore(false);
      setSearched(false);
      return;
    }
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void run(query, channelId, author);
    }, debounceMs);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [query, channelId, author, hasFilter, run]);

  const submit = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    void run(query, channelId, author);
  }, [query, channelId, author, run]);

  const clear = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    seq.current++;
    setQuery("");
    setChannelId("all");
    setAuthor("all");
    setResults([]);
    setHasMore(false);
    setLoading(false);
    setLoadingMore(false);
    setSearched(false);
  }, []);

  const loadOlder = useCallback(async () => {
    const last = results[results.length - 1]?.message.id;
    if (last === undefined || loadingMore || !hasMore) return;
    const id = seq.current;
    setLoadingMore(true);
    try {
      const older = await server.api<SearchPage>(searchPath(query, channelId, author, last));
      if (seq.current !== id) return;
      setResults((prev) =>
        prev[prev.length - 1]?.message.id === last ? [...prev, ...older.results] : prev,
      );
      setHasMore(older.hasMore);
    } catch (e) {
      if (seq.current === id) toast((e as Error).message);
    } finally {
      if (seq.current === id) setLoadingMore(false);
    }
  }, [results, loadingMore, hasMore, query, channelId, author, server]);

  const removeChannel = useCallback((deletedId: number) => {
    setChannelId((cur) => (cur === String(deletedId) ? "all" : cur));
    setResults((prev) => prev.filter((r) => r.channel.id !== deletedId));
  }, []);

  const removeMessage = useCallback((deletedId: number) => {
    setResults((prev) =>
      prev.filter((r) => r.message.id !== deletedId && r.message.threadRootId !== deletedId),
    );
  }, []);

  const updateMessage = useCallback((updated: Message) => {
    setResults((prev) =>
      prev.map((r) => (r.message.id === updated.id ? { ...r, message: updated } : r)),
    );
  }, []);

  return {
    query,
    setQuery,
    channelId,
    setChannelId,
    author,
    setAuthor,
    results,
    hasMore,
    loading,
    loadingMore,
    searched,
    hasFilter,
    submit,
    clear,
    loadOlder,
    removeChannel,
    removeMessage,
    updateMessage,
  };
}
