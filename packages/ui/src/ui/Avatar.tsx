import { useState } from "react";
import { cn } from "cn";

export type AvatarSize = 16 | 20 | 28 | 32;

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function avatarMonogram(username: string): string {
  const trimmed = username.trim();
  if (!trimmed) return "?";
  if (segmenter) {
    const first = segmenter.segment(trimmed)[Symbol.iterator]().next();
    if (!first.done && first.value?.segment) {
      return first.value.segment.toLocaleUpperCase();
    }
  }
  return (Array.from(trimmed)[0] ?? "?").toLocaleUpperCase();
}

export function Avatar({
  username,
  src,
  size,
  offline = false,
  speaking = false,
  className,
}: {
  username: string;
  src?: string;
  size: AvatarSize;
  offline?: boolean;
  speaking?: boolean;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;
  const fontSize = Math.max(9, Math.round(size * 0.44));

  return (
    <span
      data-avatar={username}
      aria-hidden="true"
      style={{ width: size, height: size, fontSize }}
      className={cn("avatar", offline && "opacity-55", speaking && "avatar-speaking", className)}
    >
      {showImage ? (
        <img
          src={src}
          width={size}
          height={size}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src ?? null)}
          className="block size-full object-cover"
        />
      ) : (
        <span>{avatarMonogram(username)}</span>
      )}
    </span>
  );
}
