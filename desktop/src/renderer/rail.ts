import type { DesktopSnapshot, ServerViewSnapshot } from "../shared/ipc";
import { applyCachedTheme, applyTheme } from "./theme-sync.js";

applyCachedTheme();

const serverList = document.getElementById("server-list") as HTMLDivElement;
const connectRow = document.getElementById("connect-row") as HTMLDivElement;
const connectBtn = document.getElementById("connect-btn") as HTMLButtonElement;
const settingsRow = document.getElementById("settings-row") as HTMLDivElement;
const settingsBtn = document.getElementById("settings-btn") as HTMLButtonElement;

function formatUnread(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function setRowIndicator(row: HTMLElement, active: boolean): void {
  const existing = row.querySelector(".rail-indicator");
  if (active && !existing) {
    const bar = document.createElement("span");
    bar.className = "rail-indicator";
    row.prepend(bar);
  } else if (!active && existing) {
    existing.remove();
  }
}

function buildServerRow(
  server: ServerViewSnapshot,
  index: number,
  active: boolean,
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "rail-row";

  if (active) {
    const bar = document.createElement("span");
    bar.className = "rail-indicator";
    row.appendChild(bar);
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "rail-tile";
  if (active) button.classList.add("is-active");
  if (server.loadError) button.classList.add("has-error");

  const shortcut = index < 9 ? ` (Ctrl+${index + 1})` : "";
  const status = server.loadError ? "\nConnection error" : server.connected ? "\nConnected" : "";
  button.title = `${server.label}${shortcut}\n${server.origin}${status}`;
  button.setAttribute("aria-label", server.label);
  button.setAttribute("aria-current", active ? "page" : "false");

  const label = document.createElement("span");
  label.textContent = server.monogram;
  button.appendChild(label);

  if (server.connected || server.loadError) {
    const dot = document.createElement("span");
    dot.className = server.loadError ? "rail-dot is-error" : "rail-dot";
    button.appendChild(dot);
  }

  if (server.unreadCount > 0) {
    const badge = document.createElement("span");
    badge.className = "rail-badge";
    badge.textContent = formatUnread(server.unreadCount);
    button.appendChild(badge);
  }

  button.addEventListener("click", () => {
    void window.irvcDesktop.selectServer(server.id);
  });

  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void window.irvcDesktop.openServerMenu(server.id);
  });

  row.appendChild(button);
  return row;
}

function render(state: DesktopSnapshot): void {
  applyTheme(state.theme);

  const activeServerId = state.active.kind === "server" ? state.active.serverId : null;
  serverList.replaceChildren(
    ...state.servers.map((server, index) =>
      buildServerRow(server, index, server.id === activeServerId),
    ),
  );

  const isConnect = state.active.kind === "connect";
  connectBtn.classList.toggle("is-active", isConnect);
  setRowIndicator(connectRow, isConnect);

  const isSettings = state.active.kind === "settings";
  settingsBtn.classList.toggle("is-active", isSettings);
  setRowIndicator(settingsRow, isSettings);
}

connectBtn.addEventListener("click", () => {
  void window.irvcDesktop.openConnect();
});

settingsBtn.addEventListener("click", () => {
  void window.irvcDesktop.openSettings();
});

window.irvcDesktop.onState(render);
void window.irvcDesktop.getState().then(render);
