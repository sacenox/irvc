import type { ComponentProps, ReactNode } from "react";
import { Button as SdkButton } from "@ui-sdk/react/button";
import { cn } from "cn";

export type Variant = "primary" | "secondary" | "ghost" | "danger";
export type Size = "sm" | "md" | "lg";

export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...props
}: Omit<ComponentProps<typeof SdkButton>, "className"> & {
  variant?: Variant;
  size?: Size;
  className?: string;
}) {
  return (
    <SdkButton
      type={type}
      className={cn("btn", `btn-${variant}`, `btn-${size}`, className)}
      {...props}
    />
  );
}

export function IconButton({
  label,
  variant = "ghost",
  size = "md",
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof SdkButton>, "className" | "children"> & {
  label: string;
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
}) {
  return (
    <SdkButton
      type="button"
      aria-label={label}
      title={label}
      className={cn("btn", `btn-${variant}`, "icon-btn", `icon-btn-${size}`, className)}
      {...props}
    >
      {children}
    </SdkButton>
  );
}
