import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { cn } from "cn";

export function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
  className,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  className?: string;
}) {
  return (
    <label
      className={cn(
        "relative flex w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-left text-sm transition-colors",
        disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-raised",
        className,
      )}
    >
      <span className="min-w-0">
        <span className="block truncate">{label}</span>
        {hint && <span className="block text-xs text-faint">{hint}</span>}
      </span>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="flex h-5 w-9 shrink-0 items-center rounded-full border border-line bg-surface p-0.5 transition-colors data-checked:border-accent data-checked:bg-accent/25"
      >
        <SwitchThumb className="size-3.5 rounded-full bg-faint transition-transform data-checked:translate-x-4 data-checked:bg-accent" />
      </Switch>
    </label>
  );
}
