import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Check } from "lucide-react";
import {
  Menu as SdkMenu,
  MenuCheckboxItem as SdkMenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem as SdkMenuItem,
  MenuItemIndicator,
  MenuSeparator as SdkMenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import { cn } from "cn";
import { useServerActive } from "../lib/server";

export function Menu({
  trigger,
  children,
  align = "end",
  className,
}: {
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "end";
  className?: string;
}) {
  const active = useServerActive();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  return (
    <SdkMenu open={open} onOpenChange={setOpen}>
      <MenuTrigger render={trigger} />
      <MenuContent
        sideOffset={4}
        align={align}
        collisionPadding={8}
        className={cn("menu", className)}
      >
        {children}
      </MenuContent>
    </SdkMenu>
  );
}

export function MenuItem({
  onSelect,
  danger,
  children,
  className,
}: {
  onSelect?: () => void;
  danger?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <SdkMenuItem
      destructive={danger}
      onSelect={onSelect}
      className={cn("menu-item", danger && "menu-item-danger", className)}
    >
      {children}
    </SdkMenuItem>
  );
}

export function MenuCheckboxItem({
  value,
  checked,
  onCheckedChange,
  children,
  className,
}: {
  value: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <SdkMenuCheckboxItem
      value={value}
      checked={checked}
      onCheckedChange={onCheckedChange}
      className={cn("menu-item", className)}
    >
      <MenuItemIndicator
        keepMounted
        className="inline-flex size-3.5 shrink-0 items-center justify-center data-unchecked:invisible"
      >
        <Check size={14} aria-hidden="true" />
      </MenuItemIndicator>
      {children}
    </SdkMenuCheckboxItem>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <MenuGroupLabel className="px-2.5 py-1.5 text-[0.7rem] tracking-widest text-faint uppercase">
      {children}
    </MenuGroupLabel>
  );
}

export function MenuSeparator() {
  return <SdkMenuSeparator className="divider" />;
}

export { MenuGroup };
