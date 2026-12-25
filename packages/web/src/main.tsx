import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles";
import { wireAmplifyToCognito } from "./amplify-setup";
import { SessionKeeper } from "./session-keeper";
import { App } from "./App";
import { loadFirstPage } from "./lazy-pages";

wireAmplifyToCognito();
loadFirstPage(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionKeeper>
        <App />
      </SessionKeeper>
    </BrowserRouter>
  </StrictMode>,
);