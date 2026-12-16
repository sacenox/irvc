import type { FormEventHandler, ReactNode } from "react";

export default function AuthShell({
  subtitle,
  serverLabel,
  serverOrigin,
  beforeForm,
  onSubmit,
  children,
}: {
  subtitle: string;
  serverLabel?: string;
  serverOrigin?: string;
  beforeForm?: ReactNode;
  onSubmit: FormEventHandler<HTMLFormElement>;
  children: ReactNode;
}) {
  return (
    <div className="grid h-full overflow-y-auto place-items-center bg-bg p-6">
      <div className="w-full max-w-xs">
        <div className="mb-6">
          <div className="flex items-baseline gap-2">
            <span className="text-lg font-semibold text-accent">irvc</span>
            <span className="text-xs text-faint">{subtitle}</span>
          </div>
          {serverLabel && (
            <div className="mt-1.5 min-w-0 text-xs text-muted">
              <div className="truncate font-medium text-fg">{serverLabel}</div>
              {serverOrigin && <div className="truncate font-mono text-faint">{serverOrigin}</div>}
            </div>
          )}
        </div>
        {beforeForm && <div className="mb-3">{beforeForm}</div>}
        <form onSubmit={onSubmit} className="space-y-2">
          {children}
        </form>
      </div>
    </div>
  );
}
