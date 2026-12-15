import type { DesktopSnapshot, ServerViewSnapshot } from "../shared/ipc";
import { applyCachedTheme, applyTheme } from "./theme-sync.js";

applyCachedTheme();

const keepConnectedInput = document.getElementById("keep-connected") as HTMLInputElement;
const serversSection = document.getElementById("servers-section") as HTMLElement;
const serversList = document.getElementById("servers-list") as HTMLDivElement;

interface ServerRowElements {
  row: HTMLDivElement;
  labelInput: HTMLInputElement;
  saveBtn: HTMLButtonElement;
  originEl: HTMLSpanElement;
  statusEl: HTMLSpanElement;
  clearBtn: HTMLButtonElement;
  savedLabel: string;
}

const rowsById = new Map<string, ServerRowElements>();
let lastFocusedRenameId: string | undefined;

function createServerRow(server: ServerViewSnapshot): ServerRowElements {
  const row = document.createElement("div");
  row.className = "manage-row";

  const top = document.createElement("div");
  top.className = "manage-top";

  const renameForm = document.createElement("form");
  renameForm.className = "manage-rename";

  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.className = "input";
  labelInput.value = server.label;
  labelInput.setAttribute("aria-label", `Label for ${server.origin}`);

  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.className = "btn btn-secondary btn-sm";
  saveBtn.textContent = "Save";
  saveBtn.disabled = true;

  const entry: ServerRowElements = {
    row,
    labelInput,
    saveBtn,
    originEl: document.createElement("span"),
    statusEl: document.createElement("span"),
    clearBtn: document.createElement("button"),
    savedLabel: server.label,
  };

  labelInput.addEventListener("input", () => {
    const trimmed = labelInput.value.trim();
    saveBtn.disabled = !trimmed || trimmed === entry.savedLabel;
  });

  renameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const trimmed = labelInput.value.trim();
    if (!trimmed || trimmed === entry.savedLabel) return;
    entry.savedLabel = trimmed;
    saveBtn.disabled = true;
    void window.irvcDesktop.renameServer(server.id, trimmed);
  });

  renameForm.append(labelInput, saveBtn);
  top.append(renameForm);

  const bottom = document.createElement("div");
  bottom.className = "manage-bottom";

  const originWrap = document.createElement("div");
  originWrap.className = "manage-origin-wrap";

  entry.originEl.className = "manage-origin";
  entry.originEl.textContent = server.origin;

  entry.statusEl.className = "manage-status";
  entry.statusEl.textContent = server.connected ? "connected" : "";
  entry.statusEl.classList.toggle("hidden", !server.connected);

  originWrap.append(entry.originEl, entry.statusEl);

  const actions = document.createElement("div");
  actions.className = "manage-actions";

  entry.clearBtn.type = "button";
  entry.clearBtn.className = "btn btn-secondary btn-sm";
  entry.clearBtn.textContent = "Clear session";
  entry.clearBtn.addEventListener("click", async () => {
    entry.clearBtn.disabled = true;
    try {
      await window.irvcDesktop.clearServerSession(server.id);
      entry.clearBtn.textContent = "Cleared";
      setTimeout(() => {
        entry.clearBtn.textContent = "Clear session";
        entry.clearBtn.disabled = false;
      }, 1500);
    } catch {
      entry.clearBtn.disabled = false;
    }
  });

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "btn btn-danger btn-sm";
  removeBtn.textContent = "Remove";
  removeBtn.addEventListener("click", () => {
    void window.irvcDesktop.removeServer(server.id);
  });

  actions.append(entry.clearBtn, removeBtn);
  bottom.append(originWrap, actions);

  row.append(top, bottom);
  return entry;
}

function syncServers(servers: ServerViewSnapshot[]): void {
  if (servers.length === 0) {
    serversSection.classList.add("hidden");
    rowsById.clear();
    serversList.replaceChildren();
    return;
  }

  serversSection.classList.remove("hidden");
  const activeIds = new Set(servers.map((s) => s.id));
  for (const [id, existing] of rowsById) {
    if (!activeIds.has(id)) {
      existing.row.remove();
      rowsById.delete(id);
    }
  }

  for (let i = 0; i < servers.length; i += 1) {
    const server = servers[i];
    let entry = rowsById.get(server.id);
    if (!entry) {
      entry = createServerRow(server);
      rowsById.set(server.id, entry);
      serversList.appendChild(entry.row);
    } else {
      const hasFocus = document.activeElement === entry.labelInput;
      const isDirty = entry.labelInput.value.trim() !== entry.savedLabel;
      entry.savedLabel = server.label;
      if (!hasFocus && !isDirty) {
        entry.labelInput.value = server.label;
        entry.saveBtn.disabled = true;
      } else {
        const trimmed = entry.labelInput.value.trim();
        entry.saveBtn.disabled = !trimmed || trimmed === entry.savedLabel;
      }
      entry.originEl.textContent = server.origin;
      entry.statusEl.textContent = server.connected ? "connected" : "";
      entry.statusEl.classList.toggle("hidden", !server.connected);
    }

    const expectedAtIndex = serversList.children[i];
    if (expectedAtIndex !== entry.row) {
      serversList.insertBefore(entry.row, expectedAtIndex ?? null);
    }
  }
}

function render(state: DesktopSnapshot): void {
  applyTheme(state.theme);
  keepConnectedInput.checked = state.settings.keepServersConnected;
  syncServers(state.servers);

  const targetRenameId = state.active.kind === "settings" ? state.active.renameServerId : undefined;
  if (targetRenameId && targetRenameId !== lastFocusedRenameId) {
    const entry = rowsById.get(targetRenameId);
    if (entry) {
      lastFocusedRenameId = targetRenameId;
      entry.labelInput.focus();
      entry.labelInput.select();
    }
  } else if (!targetRenameId) {
    lastFocusedRenameId = undefined;
  }
}

keepConnectedInput.addEventListener("change", () => {
  void window.irvcDesktop.updateSettings({ keepServersConnected: keepConnectedInput.checked });
});

window.irvcDesktop.onState(render);
void window.irvcDesktop.getState().then(render);
