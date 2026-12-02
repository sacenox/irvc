import { useCallback, useEffect, useRef, useState } from "react";
import type { WSEvent } from "./types";

const PING = 15_000;
const PONG_WAIT = 10_000;
const CONNECTING = 15_000;
const MAX_BACKOFF = 15_000;
const WAKE_HIDDEN = 5_000;

export function usePresence(
  onEvent: (ev: WSEvent) => void,
  onOpen: (reconnected: boolean) => void,
) {
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const event = useRef(onEvent);
  const opened = useRef(onOpen);
  event.current = onEvent;
  opened.current = onOpen;

  useEffect(() => {
    let reconnecting = 0;
    let pongTimer = 0;
    let retry = 0;
    let connecting = 0;
    let hidden = Date.now();
    let everOpened = false;
    let hadDrop = false;
    let closed = false;

    const proto = location.protocol === "https:" ? "wss" : "ws";
    const url = `${proto}://${location.host}/api/ws`;

    const clearPong = () => {
      window.clearTimeout(pongTimer);
      pongTimer = 0;
    };

    const schedule = () => {
      window.clearTimeout(reconnecting);
      const wait = Math.min(1000 * 2 ** retry++, MAX_BACKOFF) * (0.5 + Math.random());
      reconnecting = window.setTimeout(open, wait);
    };

    const drop = () => {
      clearPong();
      const ws = socket.current;
      if (!ws) return;
      socket.current = null;
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      hadDrop = true;
      setConnected(false);
      ws.close();
      if (!closed) schedule();
    };

    const probe = (ws: WebSocket) => {
      if (pongTimer) return;
      try {
        ws.send('{"type":"ping"}');
      } catch {
        drop();
        return;
      }
      pongTimer = window.setTimeout(drop, PONG_WAIT);
    };

    const open = () => {
      if (closed) return;
      const ws = new WebSocket(url);
      socket.current = ws;
      connecting = Date.now();
      ws.onopen = () => {
        clearPong();
        retry = 0;
        setConnected(true);
        const reconnected = everOpened || hadDrop;
        everOpened = true;
        opened.current(reconnected);
      };
      ws.onmessage = (e) => {
        const ev = JSON.parse(e.data as string) as WSEvent;
        if (ev.type === "pong") clearPong();
        else event.current(ev);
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
      const ws = socket.current;
      if (!ws) return;
      if (ws.readyState === WebSocket.CONNECTING) {
        if (Date.now() - connecting > CONNECTING) drop();
      } else if (ws.readyState === WebSocket.OPEN) {
        probe(ws);
      }
    }, PING);

    const wake = () => {
      if (closed) return;
      window.clearTimeout(reconnecting);
      retry = 0;
      const ws = socket.current;
      if (!ws) return open();
      if (ws.readyState === WebSocket.OPEN) return probe(ws);
      if (ws.readyState === WebSocket.CONNECTING && Date.now() - connecting < CONNECTING) return;
      drop();
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") hidden = Date.now();
      else if (!socket.current || Date.now() - hidden > WAKE_HIDDEN) wake();
    };

    open();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    return () => {
      closed = true;
      window.clearTimeout(reconnecting);
      clearPong();
      window.clearInterval(beat);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wake);
      socket.current?.close();
      socket.current = null;
    };
  }, []);

  const send = useCallback((data: string) => {
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(data);
  }, []);

  return { connected, send };
}
