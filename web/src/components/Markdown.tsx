import { Component, createContext, useContext, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { replaceShortcodes, useEmojis } from "../lib/emoji";
import { attachmentNames, isVideo } from "../lib/media";

const Collapsed = createContext(false);

function Media({ src, alt }: { src?: string; alt?: string }) {
  const collapsed = useContext(Collapsed);
  if (!src) return alt ? <span>{alt}</span> : null;
  if (src.endsWith("#emoji")) {
    return (
      <img
        src={src.slice(0, -6)}
        alt={alt ?? ""}
        title={alt ?? ""}
        loading="lazy"
        className="emoji-inline"
      />
    );
  }
  if (collapsed) return null;
  if (isVideo(src)) {
    return (
      <video src={`${src}#t=0.1`} controls playsInline preload="metadata">
        <a href={src}>{alt || "video"}</a>
      </video>
    );
  }
  return (
    <Dialog>
      <DialogTrigger
        type="button"
        aria-label={alt ? `zoom ${alt}` : "zoom image"}
        className="inline-block cursor-zoom-in rounded-md bg-transparent p-0 align-top"
      >
        <img src={src} alt={alt ?? ""} loading="lazy" />
      </DialogTrigger>
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent
        initialFocus="content"
        className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-transparent p-0 outline-none"
      >
        <DialogTitle className="sr-only">{alt || "image preview"}</DialogTitle>
        <DialogClose
          aria-label="close image preview"
          className="absolute -top-3 -right-3 z-10 inline-flex size-8 items-center justify-center rounded-md border border-line bg-raised text-fg shadow-lg hover:bg-surface"
        >
          <X size={15} aria-hidden="true" />
        </DialogClose>
        <DialogClose
          aria-label="close image preview"
          className="block cursor-zoom-out bg-transparent p-0"
        >
          <img
            src={src}
            alt={alt ?? ""}
            className="lightbox-img block max-h-[calc(100dvh-4rem)] max-w-[calc(100vw-4rem)] rounded object-contain shadow-xl"
          />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

const components = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: Media,
};

class Fallback extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <span className="whitespace-pre-wrap break-words">{this.props.text}</span>;
    }
    return this.props.children;
  }
}

export default function Markdown({
  text,
  collapsed,
  onToggle,
}: {
  text: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { byName, showCustom } = useEmojis();
  const names = attachmentNames(text);
  const count = names.length;
  const rendered = replaceShortcodes(text, byName, showCustom);
  return (
    <Fallback text={text}>
      {count > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <button
            type="button"
            onClick={onToggle}
            title={collapsed ? "show media" : "hide media"}
            className="flex items-center gap-1 text-xs leading-6 text-faint hover:text-muted"
          >
            {collapsed ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
            {count} attachment{count > 1 ? "s" : ""}
          </button>
          {collapsed &&
            names.map((name, i) => (
              <span
                key={i}
                className="rounded-md border border-line bg-surface px-2 py-0.5 text-xs text-muted"
              >
                {name}
              </span>
            ))}
        </div>
      )}
      <Collapsed.Provider value={collapsed}>
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
          {rendered}
        </ReactMarkdown>
      </Collapsed.Provider>
    </Fallback>
  );
}
