import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, useServer } from "./server";
import type { WSEvent } from "./types";

const PING = 15_000;
const PONG_WAIT = 10_000;
const CONNECTING = 15_000;
const MAX_BACKOFF = 15_000;
const WAKE_HIDDEN = 5_000;

export function usePresence(
  onEvent: (ev: WSEvent) => void,
  onOpen: (reconnected: boolean) => void,
  onExpired: () => void,
) {
  const server = useServer();
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const event = useRef(onEvent);
  const opened = useRef(onOpen);
  const expired = useRef(onExpired);
  event.current = onEvent;
  opened.current = onOpen;
  expired.current = onExpired;

  useEffect(() => {
    let reconnecting = 0;
    let pongTimer = 0;
    let retry = 0;
    let connecting = 0;
    let hidden = Date.now();
    let everOpened = false;
    let hadDrop = false;
    let closed = false;

    const url = server.wsUrl();

    const clearPong = () => {
      window.clearTimeout(pongTimer);
      pongTimer = 0;
    };

    const checkSession = () => {
      server.api("/me").catch((e) => {
        if (!closed && e instanceof ApiError && e.status === 401) expired.current();
      });
    };

    const schedule = () => {
      checkSession();
      window.clearTimeout(reconnecting);
      const wait = Math.min(1000 * 2 ** retry++, MAX_BACKOFF) * (0.5 + Math.random());
      reconnecting = window.setTimeout(() => {
        reconnecting = 0;
        open();
      }, wait);
    };

    const drop = (immediate = false) => {
      clearPong();
      const ws = socket.current;
      if (ws) {
        socket.current = null;
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        try {
          ws.close();
        } catch {}
      }
      hadDrop = true;
      setConnected(false);
      if (closed) return;
      if (immediate) {
        window.clearTimeout(reconnecting);
        reconnecting = 0;
        retry = 0;
        open();
      } else {
        schedule();
      }
    };

    const probe = (ws: WebSocket) => {
      if (pongTimer) return;
      try {
        ws.send('{"type":"ping"}');
      } catch {
        drop();
        return;
      }
      pongTimer = window.setTimeout(() => drop(), PONG_WAIT);
    };

    const open = () => {
      if (closed) return;
      window.clearTimeout(reconnecting);
      reconnecting = 0;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        hadDrop = true;
        setConnected(false);
        schedule();
        return;
      }
      socket.current = ws;
      connecting = Date.now();
      ws.onopen = () => {
        if (socket.current !== ws) return;
        clearPong();
        retry = 0;
        setConnected(true);
        const reconnected = everOpened || hadDrop;
        everOpened = true;
        opened.current(reconnected);
      };
      ws.onmessage = (e) => {
        if (socket.current !== ws) return;
        let ev: WSEvent;
        try {
          ev = JSON.parse(e.data as string) as WSEvent;
        } catch {
          return;
        }
        if (ev.type === "pong") {
          clearPong();
          if (ev.build) event.current(ev);
        } else {
          event.current(ev);
        }
      };
      ws.onerror = () => {
        if (socket.current !== ws) return;
        drop();
      };
      ws.onclose = () => {
        if (socket.current !== ws) return;
        clearPong();
        socket.current = null;
        hadDrop = true;
        setConnected(false);
        if (!closed) schedule();
      };
    };

    const beat = window.setInterval(() => {
      if (closed) return;
      const ws = socket.current;
      if (!ws) {
        if (!reconnecting) open();
        return;
      }
      if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        drop(true);
      } else if (ws.readyState === WebSocket.CONNECTING) {
        if (Date.now() - connecting > CONNECTING) drop();
      } else if (ws.readyState === WebSocket.OPEN) {
        probe(ws);
      }
    }, PING);

    const wake = () => {
      if (closed) return;
      window.clearTimeout(reconnecting);
      reconnecting = 0;
      retry = 0;
      const ws = socket.current;
      if (!ws) return open();
      if (ws.readyState === WebSocket.OPEN) return probe(ws);
      if (ws.readyState === WebSocket.CONNECTING && Date.now() - connecting < CONNECTING) return;
      drop(true);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") hidden = Date.now();
      else if (
        !socket.current ||
        socket.current.readyState !== WebSocket.OPEN ||
        Date.now() - hidden > WAKE_HIDDEN
      )
        wake();
    };

    const onPageShow = () => wake();

    open();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      closed = true;
      window.clearTimeout(reconnecting);
      clearPong();
      window.clearInterval(beat);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", onPageShow);
      socket.current?.close();
      socket.current = null;
    };
  }, [server]);

  const send = useCallback((data: string) => {
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(data);
  }, []);

  return { connected, send };
}
