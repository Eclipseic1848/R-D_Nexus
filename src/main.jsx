import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.jsx";
import { AssistantPurposeLayer } from "./assistants/AssistantPurposeLayer.jsx";
import "./styles.css";
import "./platform.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
    <AssistantPurposeLayer />
  </React.StrictMode>,
);
