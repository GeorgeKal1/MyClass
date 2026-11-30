import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { settlePageAfterKeyboard } from "./ios";
import "./index.css";

settlePageAfterKeyboard();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
