import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.jsx";
import { AssistantPurposeLayer } from "./assistants/AssistantPurposeLayer.jsx";
import "./app/styles.css";
import "./platform/platform.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
    <AssistantPurposeLayer />
  </React.StrictMode>,
);
