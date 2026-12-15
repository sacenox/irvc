import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { X, ZoomIn, ZoomOut } from "lucide-react";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { cn } from "cn";
import { Button, IconButton } from "../ui";
import { useServer, useServerActive } from "../lib/server";

const minScale = 1;
const maxScale = 5;
const buttonStep = 0.5;
const wheelStep = 0.25;
const doubleClickScale = 2;

export default function ImageLightbox({ src, alt }: { src: string; alt?: string }) {
  const server = useServer();
  const active = useServerActive();
  const resolvedSrc = server.mediaUrl(src);
  const [open, setOpen] = useState(false);
  const [scale, setScale] = useState(minScale);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  function clampOffset(nextScale: number, x: number, y: number) {
    if (nextScale <= minScale) return { x: 0, y: 0 };
    const img = imgRef.current;
    if (!img) return { x: 0, y: 0 };
    const maxX = Math.max(0, (img.offsetWidth * (nextScale - 1)) / 2);
    const maxY = Math.max(0, (img.offsetHeight * (nextScale - 1)) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  }

  function applyScale(next: number) {
    const clamped = Math.round(Math.min(maxScale, Math.max(minScale, next)) * 100) / 100;
    scaleRef.current = clamped;
    setScale(clamped);
    setOffset((prev) => clampOffset(clamped, prev.x, prev.y));
  }

  function resetZoom() {
    scaleRef.current = minScale;
    setScale(minScale);
    setOffset({ x: 0, y: 0 });
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      dragRef.current = null;
      setDragging(false);
      resetZoom();
    }
  }

  useEffect(() => {
    if (!active && open) {
      setOpen(false);
      dragRef.current = null;
      setDragging(false);
      resetZoom();
    }
  }, [active, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        applyScale(scaleRef.current + buttonStep);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        applyScale(scaleRef.current - buttonStep);
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      applyScale(scaleRef.current + (e.deltaY < 0 ? wheelStep : -wheelStep));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [open]);

  function onPointerDown(e: ReactPointerEvent<HTMLImageElement>) {
    if (e.button !== 0 || scaleRef.current <= minScale) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    setDragging(true);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLImageElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setOffset(clampOffset(scaleRef.current, drag.originX + dx, drag.originY + dy));
  }

  function onPointerUp(e: ReactPointerEvent<HTMLImageElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
    dragRef.current = null;
    setDragging(false);
  }

  function onDoubleClick() {
    if (scaleRef.current > minScale) resetZoom();
    else applyScale(doubleClickScale);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        type="button"
        aria-label={alt ? `zoom ${alt}` : "zoom image"}
        className="inline-block cursor-zoom-in rounded-md bg-transparent p-0 align-top"
      >
        <img src={resolvedSrc} alt={alt ?? ""} loading="lazy" />
      </DialogTrigger>
      <DialogBackdrop className="dialog-backdrop z-50" onClick={(e) => e.stopPropagation()} />
      <DialogContent
        initialFocus="content"
        onClick={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) handleOpenChange(false);
        }}
        className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-transparent outline-none"
      >
        <DialogTitle className="sr-only">{alt || "image preview"}</DialogTitle>
        <div className="pointer-events-none z-10 flex shrink-0 items-center justify-end p-3">
          <div
            role="toolbar"
            aria-label="image zoom controls"
            className="pointer-events-auto flex items-center gap-1 rounded-md border border-line bg-raised p-1 shadow-lg"
          >
            <IconButton
              label="zoom out"
              size="sm"
              disabled={scale <= minScale}
              onClick={() => applyScale(scaleRef.current - buttonStep)}
            >
              <ZoomOut />
            </IconButton>
            <Button
              variant="ghost"
              size="sm"
              aria-label="reset zoom"
              disabled={scale === minScale && offset.x === 0 && offset.y === 0}
              onClick={resetZoom}
              className="h-7 min-w-12 px-2 font-mono text-xs tabular-nums"
            >
              {Math.round(scale * 100)}%
            </Button>
            <IconButton
              label="zoom in"
              size="sm"
              disabled={scale >= maxScale}
              onClick={() => applyScale(scaleRef.current + buttonStep)}
            >
              <ZoomIn />
            </IconButton>
            <div className="mx-0.5 h-4 w-px bg-line" />
            <DialogClose
              aria-label="close image preview"
              title="close image preview"
              className="btn btn-ghost icon-btn icon-btn-sm"
            >
              <X />
            </DialogClose>
          </div>
        </div>
        <div
          ref={stageRef}
          onClick={(e) => {
            if (e.target === e.currentTarget) handleOpenChange(false);
          }}
          className="flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 pb-6"
        >
          <img
            ref={imgRef}
            src={resolvedSrc}
            alt={alt ?? ""}
            draggable={false}
            onDoubleClick={onDoubleClick}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            }}
            className={cn(
              "lightbox-img block h-auto w-auto max-h-[calc(100dvh-6rem)] max-w-[calc(100vw-3rem)] select-none rounded object-contain shadow-xl",
              scale > minScale
                ? dragging
                  ? "cursor-grabbing touch-none"
                  : "cursor-grab touch-none"
                : "cursor-zoom-in",
              !dragging && "transition-transform duration-100",
            )}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
