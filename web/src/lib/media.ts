export function isVideo(url: string) {
  return /\.(mp4|webm)(?:[?#]|$)/i.test(url);
}

export function hasMedia(body: string) {
  return /!\[[^\]]*\]\([^)]+\)/.test(body);
}

export function attachmentNames(body: string) {
  return [...body.matchAll(/!\[([^\]]*)\]\([^)]+\)/g)].map((m) => m[1] || "attachment");
}
