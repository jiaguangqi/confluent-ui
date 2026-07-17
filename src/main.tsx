import React from "react";
import ReactDOM from "react-dom/client";
import ClusterApp from "./ClusterApp";
import "./cluster.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ClusterApp />
  </React.StrictMode>
);
