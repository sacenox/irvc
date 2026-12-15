import type { DesktopSnapshot, ServerViewSnapshot } from "../shared/ipc";
import { applyCachedTheme, applyTheme } from "./theme-sync.js";

applyCachedTheme();

const form = document.getElementById("connect-form") as HTMLFormElement;
const urlInput = document.getElementById("server-url") as HTMLInputElement;
const labelInput = document.getElementById("server-label") as HTMLInputElement;
const errorEl = document.getElementById("connect-error") as HTMLParagraphElement;
const submitBtn = document.getElementById("connect-submit") as HTMLButtonElement;
const savedSection = document.getElementById("saved-section") as HTMLElement;
const savedList = document.getElementById("saved-list") as HTMLDivElement;

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.classList.toggle("hidden", message.length === 0);
}

function buildSavedRow(server: ServerViewSnapshot): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "server-item";

  const monogram = document.createElement("div");
  monogram.className = "server-monogram";
  monogram.textContent = server.monogram;

  const meta = document.createElement("div");
  meta.className = "server-meta";

  const nameRow = document.createElement("div");
  nameRow.className = "server-name-row";

  const name = document.createElement("span");
  name.className = "server-name";
  name.textContent = server.label;
  nameRow.appendChild(name);

  if (server.connected) {
    const status = document.createElement("span");
    status.className = "server-status";
    status.textContent = "connected";
    nameRow.appendChild(status);
  }

  const origin = document.createElement("div");
  origin.className = "server-origin";
  origin.textContent = server.origin;

  meta.append(nameRow, origin);

  const actions = document.createElement("div");
  actions.className = "server-actions";

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "btn btn-secondary btn-sm";
  openBtn.textContent = "Open";
  openBtn.addEventListener("click", () => {
    void window.irvcDesktop.selectServer(server.id);
  });

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "btn btn-danger btn-sm";
  removeBtn.textContent = "Remove";
  removeBtn.addEventListener("click", () => {
    void window.irvcDesktop.removeServer(server.id);
  });

  actions.append(openBtn, removeBtn);
  row.append(monogram, meta, actions);
  return row;
}

function render(state: DesktopSnapshot): void {
  applyTheme(state.theme);

  if (state.servers.length === 0) {
    savedSection.classList.add("hidden");
    savedList.replaceChildren();
    return;
  }

  savedSection.classList.remove("hidden");
  savedList.replaceChildren(...state.servers.map(buildSavedRow));
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("");
  submitBtn.disabled = true;
  try {
    const result = await window.irvcDesktop.connectServer(urlInput.value, labelInput.value);
    if (!result.ok) {
      showError(result.error);
      urlInput.focus();
      return;
    }
    urlInput.value = "";
    labelInput.value = "";
  } finally {
    submitBtn.disabled = false;
  }
});

urlInput.addEventListener("input", () => {
  if (!errorEl.classList.contains("hidden")) {
    showError("");
  }
});

window.irvcDesktop.onState(render);
void window.irvcDesktop.getState().then(render);
