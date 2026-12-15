import type { ComponentProps } from "react";
import {
  Popover,
  PopoverClose,
  PopoverContent as SdkPopoverContent,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import { cn } from "cn";

export function PopoverContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  ...props
}: Omit<ComponentProps<typeof SdkPopoverContent>, "className"> & {
  className?: string;
}) {
  return (
    <SdkPopoverContent
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn("popover", className)}
      {...props}
    />
  );
}

export { Popover, PopoverClose, PopoverTrigger };
