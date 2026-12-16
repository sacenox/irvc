import { Copy, Minus, Square, X } from "lucide-react";

const CONTROL_BUTTON_CLASS =
  "inline-flex h-full w-11 items-center justify-center text-muted transition-colors hover:bg-raised hover:text-fg focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

const CLOSE_BUTTON_CLASS =
  "inline-flex h-full w-11 items-center justify-center text-muted transition-colors hover:bg-danger/15 hover:text-danger focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

export default function TitleBar({
  title,
  maximized,
  showControls,
  onMinimize,
  onToggleMaximize,
  onClose,
}: {
  title: string;
  maximized: boolean;
  showControls: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}) {
  return (
    <header className="titlebar-drag grid h-9 w-full shrink-0 grid-cols-[1fr_minmax(0,auto)_1fr] items-center border-b border-line bg-surface select-none">
      {showControls ? (
        <div className="flex h-full w-14 shrink-0 items-center justify-center" aria-hidden="true">
          <span className="flex size-5 items-center justify-center rounded-md border border-line/70 bg-raised/60">
            <span className="size-2 rounded-full bg-accent" />
          </span>
        </div>
      ) : (
        <div className="h-full w-[4.5rem] shrink-0" aria-hidden="true" />
      )}

      <div className="min-w-0 px-2 text-center">
        <span className="block truncate text-xs font-medium text-muted">{title}</span>
      </div>

      {showControls ? (
        <div className="titlebar-no-drag flex h-full shrink-0 items-center justify-self-end">
          <button
            type="button"
            aria-label="minimize"
            title="minimize"
            onClick={onMinimize}
            className={CONTROL_BUTTON_CLASS}
          >
            <Minus className="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={maximized ? "restore" : "maximize"}
            title={maximized ? "restore" : "maximize"}
            onClick={onToggleMaximize}
            className={CONTROL_BUTTON_CLASS}
          >
            {maximized ? (
              <Copy className="size-3 -scale-x-100" aria-hidden="true" />
            ) : (
              <Square className="size-3" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            aria-label="close"
            title="close"
            onClick={onClose}
            className={CLOSE_BUTTON_CLASS}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div aria-hidden="true" />
      )}
    </header>
  );
}
