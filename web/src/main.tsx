import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import Toasts from "./components/Toasts";
import { applyTheme, loadPrefs } from "./lib/theme";

applyTheme(loadPrefs());

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <Toasts />
  </>,
);
