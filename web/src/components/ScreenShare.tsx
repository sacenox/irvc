import { useEffect, useRef } from "react";
import type { Track } from "livekit-client";

export default function ScreenShareView({ track }: { track: Track }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
      <video
        ref={ref}
        autoPlay
        playsInline
        muted
        className="absolute inset-0 h-full w-full object-contain"
      />
    </div>
  );
}
