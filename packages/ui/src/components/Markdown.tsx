import {
  Component,
  createContext,
  isValidElement,
  useContext,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { ChevronDown, ChevronRight, Download, File, ImageDown } from "lucide-react";
import { replaceShortcodes, useEmojis } from "../lib/emoji";
import { attachmentNames, isUploadedFile, isVideo } from "../lib/media";
import { useServer, type ServerClient } from "../lib/server";
import ImageLightbox from "./ImageLightbox";

const Collapsed = createContext(false);

function fileNameFromUrl(url: string) {
  const clean = url.split(/[?#]/, 1)[0];
  return clean.slice(clean.lastIndexOf("/") + 1) || "file";
}

function textFromChildren(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textFromChildren).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) {
    return textFromChildren(children.props.children);
  }
  return "";
}

function FileAttachment({ href, label }: { href: string; label?: string }) {
  const server = useServer();
  const resolved = server.mediaUrl(href);
  const name = label?.trim() || fileNameFromUrl(href);
  const downloadName = name.replace(/[/\\]+/g, "_");
  return (
    <a href={resolved} download={downloadName} title={name} className="file-attachment">
      <File className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 truncate">{name}</span>
      <Download className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
    </a>
  );
}

const giphyMediaHost = /^(media\d*|i)\.giphy\.com$/;

function externalHost(server: ServerClient, src: string) {
  const own = server.origin || window.location.origin;
  try {
    const url = new URL(server.mediaUrl(src), own);
    const trusted = url.protocol === "https:" && giphyMediaHost.test(url.host);
    return trusted || url.origin === new URL(own).origin ? null : url.host;
  } catch {
    return src;
  }
}

function ExternalMedia({ src, alt, host }: { src: string; alt?: string; host: string }) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  if (loadedSrc === src) return <InlineMedia src={src} alt={alt} />;
  return (
    <button
      type="button"
      title={src}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setLoadedSrc(src);
      }}
      className="file-attachment"
    >
      <ImageDown className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 truncate">
        load {alt || (isVideo(src) ? "video" : "image")} from {host}
      </span>
    </button>
  );
}

function InlineMedia({ src, alt }: { src: string; alt?: string }) {
  const server = useServer();
  if (!isVideo(src)) return <ImageLightbox src={src} alt={alt} />;
  const resolved = server.mediaUrl(src);
  return (
    <video src={`${resolved}#t=0.1`} controls playsInline preload="metadata">
      <a href={resolved}>{alt || "video"}</a>
    </video>
  );
}

function Media({ src, alt }: { src?: string; alt?: string }) {
  const server = useServer();
  const collapsed = useContext(Collapsed);
  if (!src) return alt ? <span>{alt}</span> : null;
  const host = externalHost(server, src);
  if (host === null && src.endsWith("#emoji")) {
    return (
      <img
        src={server.mediaUrl(src.slice(0, -6))}
        alt={alt ?? ""}
        title={alt ?? ""}
        loading="lazy"
        className="emoji-inline"
      />
    );
  }
  if (isUploadedFile(src)) {
    return <FileAttachment href={src} label={alt} />;
  }
  if (collapsed) return null;
  if (host !== null) return <ExternalMedia src={src} alt={alt} host={host} />;
  return <InlineMedia src={src} alt={alt} />;
}

const components = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    if (href && isUploadedFile(href)) {
      return <FileAttachment href={href} label={textFromChildren(children)} />;
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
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
