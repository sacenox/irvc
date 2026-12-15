const baseIcon =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' fill='%230a0806'/><circle cx='16' cy='16' r='5' fill='%23ffcc55'/></svg>";

const unreadIcon =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' fill='%230a0806'/><circle cx='16' cy='16' r='5' fill='%23ffcc55'/><circle cx='24' cy='8' r='8' fill='%230a0806'/><circle cx='24' cy='8' r='6' fill='%23ef4444'/></svg>";

export function setFaviconBadge(hasUnread: boolean) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  const next = hasUnread ? unreadIcon : baseIcon;
  if (link.getAttribute("href") !== next) {
    link.setAttribute("href", next);
  }
}
