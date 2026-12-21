const embedPattern = /!\[((?:\\.|[^\]\\])*)\]\(([^)]+)\)/g;

export function isVideo(url: string) {
  return /\.(mp4|webm)(?:[?#]|$)/i.test(url);
}

export function isInlineImage(url: string) {
  return /\.(png|jpe?g|gif|webp)(?:[?#]|$)/i.test(url);
}

export function isInlineMedia(url: string) {
  return isInlineImage(url) || isVideo(url);
}

export function isUploadedFile(url: string) {
  return (url.startsWith("/api/media/") || url.startsWith("/api/v1/media/")) && !isInlineMedia(url);
}

export function uploadMarkdown(name: string, url: string) {
  const label = (name.trim() || "file").replace(/[\\[\]*`~<>]/g, "\\$&").replace(/[\r\n]+/g, " ");
  return isInlineMedia(url) ? `![${label}](${url})` : `[${label}](${url})`;
}

export function uploadLimitMessage(limit: number) {
  const mib = 1024 * 1024;
  if (limit >= mib && limit % mib === 0) return `file is larger than ${limit / mib} MB`;
  if (limit >= mib) return `file is larger than ${(limit / mib).toFixed(1)} MB`;
  if (limit >= 1024) return `file is larger than ${Math.floor(limit / 1024)} KB`;
  return `file is larger than ${limit} bytes`;
}

export function hasMedia(body: string) {
  for (const m of body.matchAll(embedPattern)) {
    if (!isUploadedFile(m[2])) return true;
  }
  return false;
}

export function attachmentNames(body: string) {
  const names: string[] = [];
  for (const m of body.matchAll(embedPattern)) {
    if (!isUploadedFile(m[2])) {
      names.push(m[1].replace(/\\([\\[\]*_`~<>])/g, "$1") || "attachment");
    }
  }
  return names;
}
