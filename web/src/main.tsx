import { createRoot } from "react-dom/client";
import "@fontsource-variable/figtree";
import "@fontsource-variable/figtree/wght-italic.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "@irvc/ui/styles.css";
import {
  AppPrefsProvider,
  Toasts,
  applyTheme,
  applyTypography,
  loadPrefs,
  loadSettings,
} from "@irvc/ui";
import App from "./App";

applyTheme(loadPrefs());
applyTypography(loadSettings());

createRoot(document.getElementById("root")!).render(
  <AppPrefsProvider>
    <App />
    <Toasts />
  </AppPrefsProvider>,
);
