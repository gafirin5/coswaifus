import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/*
 * Standalone Coswaifus Archive app.
 *
 * Default dev port is 5173 (Vite's default). Override it per run with the CLI,
 * e.g. `npm run dev -- --host 0.0.0.0 --port 5180`, so two checkouts can run
 * side by side. `strictPort` is off so Vite falls forward to the next free
 * port instead of failing when 5173 is already taken.
 */
const apiTarget = `http://127.0.0.1:${process.env.COSWAIFUS_API_PORT || process.env.UMBRA_API_PORT || 8787}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
      "/media": { target: apiTarget, changeOrigin: true },
    },
  },
  preview: {
    port: 4173,
    host: true,
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
});
