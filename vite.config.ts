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
        for (const file of [
          "tesseract-worker.js",
          "tesseract-core.wasm",
          "tesseract-core-fallback.wasm",
        ])
          cpSync(
            "node_modules/tesseract-wasm/dist/" + file,
            "public/ocr/" + file,
          );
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
