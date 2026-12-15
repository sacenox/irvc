import type { ComponentProps, ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Field as SdkField, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input as SdkInput } from "@ui-sdk/react/input";
import {
  Select as SdkSelect,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Textarea as SdkTextarea } from "@ui-sdk/react/textarea";
import { cn } from "cn";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <SdkField className="relative block space-y-1.5">
      <FieldLabel className="block text-xs text-muted">{label}</FieldLabel>
      {children}
      {hint && <FieldDescription className="block text-xs text-faint">{hint}</FieldDescription>}
    </SdkField>
  );
}

export function TextInput({
  className,
  scale = "md",
  ...props
}: Omit<ComponentProps<typeof SdkInput>, "className"> & {
  scale?: "md" | "lg";
  className?: string;
}) {
  return <SdkInput className={cn("input", `input-${scale}`, className)} {...props} />;
}

export function TextArea({
  className,
  ...props
}: Omit<ComponentProps<typeof SdkTextarea>, "className"> & {
  className?: string;
}) {
  return <SdkTextarea className={cn("input resize-none py-2 leading-6", className)} {...props} />;
}

export function Select({
  value,
  onChange,
  options,
  className,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  return (
    <SdkSelect
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
      placeholder={placeholder}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn(
          "input input-md flex items-center justify-between gap-2 text-left data-open:border-accent",
          className,
        )}
      >
        <SelectValue className="min-w-0 truncate" />
        <ChevronDown size={14} className="shrink-0 text-faint" aria-hidden="true" />
      </SelectTrigger>
      <SelectContent sideOffset={4} collisionPadding={8} className="select-content">
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} label={o.label} className="select-item">
            <span className="min-w-0 truncate">{o.label}</span>
            <SelectItemIndicator className="shrink-0 text-accent">
              <Check size={14} aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </SdkSelect>
  );
}
