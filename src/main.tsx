import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { App } from "./App";
import "./styles.css";

async function start() {
  if (import.meta.env.DEV && !isTauri()) {
    const { preview } = await import("../tests/demo");
    preview({ total: 100000 });
  }
  createRoot(document.getElementById("root")!).render(<App />);
}
void start();
import "./assets/browse.css";
