import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./theme.css";
import "./layout.css";
import { wireAmplifyToCognito } from "./amplify-setup";
import { SessionKeeper } from "./session-keeper";
import { App } from "./App";

wireAmplifyToCognito();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionKeeper>
        <App />
      </SessionKeeper>
    </BrowserRouter>
  </StrictMode>,
);