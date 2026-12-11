import "leaflet/dist/leaflet.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { initLocale } from "./i18n";
import { initUnits } from "./state/units";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

// The language is chosen (address, saved choice, browser) and its catalog loaded before the first paint.
initUnits();
void initLocale()
  .catch(() => undefined)
  .then(() => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
