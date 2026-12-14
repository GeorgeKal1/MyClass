import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { settlePageAfterKeyboard } from "./ios";
import "./index.css";
import "./look-balance.css";
import { applyLook } from "./look";

settlePageAfterKeyboard();
applyLook();

// The fonts apply when they arrive; until then (or if they never do) the text shows in the next font
document.getElementById("fontshare")?.setAttribute("rel", "stylesheet");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
