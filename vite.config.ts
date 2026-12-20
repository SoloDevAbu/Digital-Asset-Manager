import { cpSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "local-document-resources",
      configResolved() {
        for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"])
          cpSync("node_modules/pdfjs-dist/" + dir, "public/pdf/" + dir, {
            recursive: true,
            filter: (path) => !path.includes("quickjs"),
          });
      },
    },
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 3000,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    reporters: ["default", ["junit", { outputFile: "reports/unit.xml" }]],
  },
});
