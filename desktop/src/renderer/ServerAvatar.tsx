import { useEffect, useState } from "react";
import { serverMonogram } from "../main/server-url";

export default function ServerAvatar({
  label,
  favicon,
  size = "rail",
}: {
  label: string;
  favicon?: string | null;
  size?: "rail" | "list";
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [favicon]);

  if (favicon && !failed) {
    return (
      <img
        src={favicon}
        alt=""
        aria-hidden="true"
        draggable={false}
        onError={() => setFailed(true)}
        className={
          size === "list" ? "size-5 rounded-sm object-contain" : "size-6 rounded-sm object-contain"
        }
      />
    );
  }

  return <span aria-hidden="true">{serverMonogram(label)}</span>;
}
