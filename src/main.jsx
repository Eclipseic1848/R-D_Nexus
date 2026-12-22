import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.jsx";
import { AssistantPurposeLayer } from "./assistants/AssistantPurposeLayer.jsx";
import { observeSlowRequests } from "./http/slow-requests.ts";
import "./app/styles.css";
import "./platform/platform.css";

observeSlowRequests();

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
    <AssistantPurposeLayer />
  </React.StrictMode>,
);
