import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { Trash2, Upload } from "lucide-react";
import { cn } from "cn";
import { Avatar, Button, Section, Slider, avatarMonogram } from "../ui";
import { useAppSettings } from "../lib/prefs";
import { useOptionalServer } from "../lib/server";
import { toast, toastInfo } from "../lib/toast";

const stageSize = 208;
const exportSize = 256;
const maxFileBytes = 8 << 20;
const allowedMime = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function computeCropRect(
  srcW: number,
  srcH: number,
  viewSize: number,
  zoom: number,
  panX: number,
  panY: number,
) {
  const baseScale = Math.max(viewSize / srcW, viewSize / srcH);
  const scale = baseScale * zoom;
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const maxOffsetX = Math.max(0, (drawW - viewSize) / 2);
  const maxOffsetY = Math.max(0, (drawH - viewSize) / 2);
  const ox = Math.max(-maxOffsetX, Math.min(maxOffsetX, panX * viewSize));
  const oy = Math.max(-maxOffsetY, Math.min(maxOffsetY, panY * viewSize));
  return {
    x: (viewSize - drawW) / 2 + ox,
    y: (viewSize - drawH) / 2 + oy,
    w: drawW,
    h: drawH,
    clampedPanX: viewSize > 0 ? ox / viewSize : 0,
    clampedPanY: viewSize > 0 ? oy / viewSize : 0,
  };
}

function renderCroppedCanvas(
  img: HTMLImageElement,
  size: number,
  zoom: number,
  panX: number,
  panY: number,
): HTMLCanvasElement | null {
  const out = document.createElement("canvas");
  out.width = size;
  out.height = size;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  const r = computeCropRect(img.naturalWidth, img.naturalHeight, size, zoom, panX, panY);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, r.x, r.y, r.w, r.h);
  return out;
}

export default function ProfileAvatarEditor({
  username,
  avatar,
  onChange,
  active = true,
}: {
  username: string;
  avatar: string;
  onChange: (nextAvatar: string) => void;
  active?: boolean;
}) {
  const server = useOptionalServer();
  const { settings, update } = useAppSettings();
  const [source, setSource] = useState<HTMLImageElement | null>(null);
  const [sourceName, setSourceName] = useState("");
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failedCurrentSrc, setFailedCurrentSrc] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);

  const revokeSourceUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => revokeSourceUrl, [revokeSourceUrl]);

  const loadFile = useCallback(
    (file: File) => {
      setError("");
      if (file.type && !allowedMime.has(file.type)) {
        setError("unsupported image type (use PNG, JPEG, WebP, or GIF)");
        return;
      }
      if (file.size > maxFileBytes) {
        setError("image is larger than 8 MB");
        return;
      }
      const nextUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          URL.revokeObjectURL(nextUrl);
          setError("could not decode image");
          return;
        }
        revokeSourceUrl();
        objectUrlRef.current = nextUrl;
        setSource(img);
        setSourceName(file.name);
        setZoom(1);
        setPanX(0);
        setPanY(0);
      };
      img.onerror = () => {
        URL.revokeObjectURL(nextUrl);
        setError("unsupported or unreadable image");
      };
      img.src = nextUrl;
    },
    [revokeSourceUrl],
  );

  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      const files = e.clipboardData?.files;
      if (!files || files.length === 0) return;
      const imgFile = Array.from(files).find((f) => f.type.startsWith("image/"));
      if (imgFile) {
        e.preventDefault();
        loadFile(imgFile);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, loadFile]);

  useEffect(() => {
    if (!source) {
      setPreviewUrl(null);
      return;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, stageSize, stageSize);
        const r = computeCropRect(
          source.naturalWidth,
          source.naturalHeight,
          stageSize,
          zoom,
          panX,
          panY,
        );
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(source, r.x, r.y, r.w, r.h);
      }
    }
    const out = renderCroppedCanvas(source, exportSize, zoom, panX, panY);
    setPreviewUrl(out ? out.toDataURL("image/png") : null);
  }, [source, zoom, panX, panY]);

  if (!server) return null;
  const client = server;
  const currentUrl = avatar ? client.mediaUrl(avatar) : "";
  const effectivePreview = previewUrl ?? (currentUrl || undefined);

  function clampPan(nextX: number, nextY: number, nextZoom: number) {
    if (!source) return;
    const r = computeCropRect(
      source.naturalWidth,
      source.naturalHeight,
      stageSize,
      nextZoom,
      nextX,
      nextY,
    );
    setPanX(r.clampedPanX);
    setPanY(r.clampedPanY);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!source || e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId || !source) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    const nextX = panX + dx / stageSize;
    const nextY = panY + dy / stageSize;
    clampPan(nextX, nextY, zoom);
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  }

  function onWheel(e: WheelEvent<HTMLDivElement>) {
    if (!source) return;
    e.preventDefault();
    const nextZoom = Math.max(
      1,
      Math.min(3, Number((zoom + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))),
    );
    setZoom(nextZoom);
    clampPan(panX, panY, nextZoom);
  }

  function onStageKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!source) return;
    const step = 0.05;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      clampPan(panX - step, panY, zoom);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      clampPan(panX + step, panY, zoom);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      clampPan(panX, panY - step, zoom);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      clampPan(panX, panY + step, zoom);
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      const nextZoom = Math.min(3, Number((zoom + 0.1).toFixed(2)));
      setZoom(nextZoom);
      clampPan(panX, panY, nextZoom);
    } else if (e.key === "-") {
      e.preventDefault();
      const nextZoom = Math.max(1, Number((zoom - 0.1).toFixed(2)));
      setZoom(nextZoom);
      clampPan(panX, panY, nextZoom);
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom(1);
      setPanX(0);
      setPanY(0);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDraggingFile(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) loadFile(f);
  }

  function cancelPending() {
    revokeSourceUrl();
    setSource(null);
    setSourceName("");
    setZoom(1);
    setPanX(0);
    setPanY(0);
    setPreviewUrl(null);
    setError("");
  }

  async function saveAvatar() {
    if (!source || busy) return;
    setBusy(true);
    setError("");
    try {
      const out = renderCroppedCanvas(source, exportSize, zoom, panX, panY);
      if (!out) throw new Error("could not render avatar");
      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("could not encode avatar");
      const updated = await client.uploadAvatar(blob, "avatar.png");
      onChange(updated.avatar ?? "");
      cancelPending();
      toastInfo("avatar updated");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "could not upload avatar";
      setError(msg);
      toast(msg);
    } finally {
      setBusy(false);
    }
  }

  async function removeAvatar() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await client.deleteAvatar();
      onChange("");
      cancelPending();
      toastInfo("avatar removed");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "could not remove avatar";
      setError(msg);
      toast(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section label="Profile" id="settings-profile">
      <div className="space-y-3">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDraggingFile(true);
          }}
          onDragLeave={() => setDraggingFile(false)}
          onDrop={onDrop}
          className={cn(
            "flex flex-col gap-4 rounded-md border p-3.5 sm:flex-row sm:items-start",
            draggingFile ? "border-dashed border-accent bg-accent/5" : "border-line bg-bg",
          )}
        >
          <div
            role={source ? "application" : undefined}
            tabIndex={source ? 0 : undefined}
            aria-label={
              source
                ? "avatar crop area: drag or use arrow keys to pan, plus or minus to zoom, zero to center"
                : undefined
            }
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onWheel={onWheel}
            onKeyDown={onStageKeyDown}
            style={{ width: stageSize, height: stageSize }}
            className={cn(
              "avatar-crop-stage relative shrink-0 overflow-hidden rounded border border-line select-none",
              source && "cursor-grab touch-none active:cursor-grabbing",
            )}
          >
            {source ? (
              <>
                <canvas
                  ref={canvasRef}
                  width={stageSize}
                  height={stageSize}
                  className="block size-full"
                />
                <div className="avatar-crop-grid pointer-events-none absolute inset-0" />
              </>
            ) : currentUrl && failedCurrentSrc !== currentUrl ? (
              <img
                src={currentUrl}
                width={stageSize}
                height={stageSize}
                alt=""
                draggable={false}
                onError={() => setFailedCurrentSrc(currentUrl)}
                className="block size-full object-cover"
              />
            ) : (
              <div className="flex size-full items-center justify-center bg-surface text-5xl font-semibold text-muted">
                {avatarMonogram(username)}
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="space-y-1">
              <div className="text-sm font-medium text-fg">{username}</div>
              <p className="text-xs text-muted">
                {source
                  ? `cropping ${sourceName}. drag to frame or use zoom.`
                  : "drop an image, paste from clipboard, or choose a file. saved as 256×256 PNG."}
              </p>
            </div>

            {source && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>zoom</span>
                  <span className="font-mono tabular-nums">{zoom.toFixed(2)}×</span>
                </div>
                <Slider
                  min={1}
                  max={3}
                  step={0.02}
                  value={zoom}
                  label="avatar zoom"
                  onChange={(v) => {
                    setZoom(v);
                    clampPan(panX, panY, v);
                  }}
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={fileRef}
                type="file"
                aria-label="avatar image"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) loadFile(f);
                  e.target.value = "";
                }}
              />
              {source ? (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => void saveAvatar()}
                  >
                    {busy ? "saving…" : "save avatar"}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setZoom(1);
                      setPanX(0);
                      setPanY(0);
                    }}
                  >
                    center
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                  >
                    replace
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={cancelPending}>
                    cancel
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => fileRef.current?.click()}
                  >
                    <Upload size={14} aria-hidden="true" />
                    {avatar ? "change avatar" : "upload avatar"}
                  </Button>
                  {avatar && (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() => void removeAvatar()}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      remove
                    </Button>
                  )}
                </>
              )}
            </div>

            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}

            <div className="border-t border-line pt-2.5">
              <div className="mb-1.5 text-xs text-faint">previews</div>
              <div className="flex flex-wrap items-end gap-4">
                {([32, 20, 16] as const).map((px) => (
                  <div key={px} className="flex flex-col items-center gap-1">
                    <Avatar username={username} src={effectivePreview} size={px} />
                    <span className="font-mono text-[0.7rem] tabular-nums text-faint">{px}px</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {!settings.showAvatars && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
            <span>
              avatars are hidden in your chat view. others with avatars enabled still see yours.
            </span>
            <button
              type="button"
              onClick={() => update({ showAvatars: true })}
              className="shrink-0 font-medium text-accent hover:underline"
            >
              show avatars
            </button>
          </div>
        )}
      </div>
    </Section>
  );
}
