import { createContext, useContext } from "react";
import { Avatar, type AvatarSize } from "../ui";
import { useOptionalServer } from "./server";

export interface AvatarStore {
  enabled: boolean;
  byId: Map<number, string>;
  byUsername: Map<string, string>;
}

const emptyAvatars: AvatarStore = {
  enabled: false,
  byId: new Map(),
  byUsername: new Map(),
};

export const AvatarContext = createContext<AvatarStore>(emptyAvatars);

export function useAvatars(): AvatarStore {
  return useContext(AvatarContext);
}

export function UserAvatar({
  username,
  userId,
  size,
  offline = false,
  speaking = false,
  className,
}: {
  username: string;
  userId?: number;
  size: AvatarSize;
  offline?: boolean;
  speaking?: boolean;
  className?: string;
}) {
  const { enabled, byId, byUsername } = useAvatars();
  const server = useOptionalServer();
  if (!enabled) return null;
  const raw = (userId !== undefined ? byId.get(userId) : undefined) ?? byUsername.get(username);
  const src = raw ? (server ? server.mediaUrl(raw) : raw) : undefined;
  return (
    <Avatar
      username={username}
      src={src}
      size={size}
      offline={offline}
      speaking={speaking}
      className={className}
    />
  );
}
