import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "@/styles/globals.css";
import "./styles.css";
import { App } from "./App";
import { applySavedTheme } from "./utils/theme";

applySavedTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
