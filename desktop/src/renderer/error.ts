import type { DesktopSnapshot } from "../shared/ipc";
import { applyCachedTheme, applyTheme } from "./theme-sync.js";

applyCachedTheme();

const urlEl = document.getElementById("error-url") as HTMLParagraphElement;
const detailEl = document.getElementById("error-detail") as HTMLParagraphElement;
const retryBtn = document.getElementById("retry-btn") as HTMLButtonElement;
const connectBtn = document.getElementById("connect-btn") as HTMLButtonElement;

function render(state: DesktopSnapshot): void {
  applyTheme(state.theme);

  const err = state.activeError;
  if (!err) {
    urlEl.textContent = "";
    detailEl.textContent = "";
    return;
  }

  urlEl.textContent = err.url;
  detailEl.textContent = `${err.description} (${err.code})`;
}

retryBtn.addEventListener("click", () => {
  void window.irvcDesktop.retryActiveServer();
});

connectBtn.addEventListener("click", () => {
  void window.irvcDesktop.openConnect();
});

window.irvcDesktop.onState(render);
void window.irvcDesktop.getState().then(render);
