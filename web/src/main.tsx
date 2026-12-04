import { createRoot } from "react-dom/client";
import "@fontsource-variable/figtree";
import "@fontsource-variable/figtree/wght-italic.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "./index.css";
import App from "./App";
import Toasts from "./components/Toasts";
import { applyTypography, loadSettings } from "./lib/settings";
import { applyTheme, loadPrefs } from "./lib/theme";

applyTheme(loadPrefs());
applyTypography(loadSettings());

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <Toasts />
  </>,
);
