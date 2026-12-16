import { useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import icon from "./icon.png";

export function App() {
  const [status, setStatus] = useState("Ready to check");
  async function checkSetup() {
    try {
      setStatus(isTauri() ? await invoke<string>("check_setup") : "Browser check passed");
    } catch {
      setStatus("Desktop check failed");
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-[#f2f5ed] px-5 text-center text-primary">
      <section>
        <img className="mx-auto mb-6 size-16" src={icon} alt="" />
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Digital Asset Manager</h1>
        <p className="mt-3 mb-7 text-base text-primary/75">Development preview</p>
        <Button onClick={checkSetup}>Check setup</Button>
        <p role="status" className="mt-4 text-sm text-primary/80">{status}</p>
      </section>
    </main>
  );
}
