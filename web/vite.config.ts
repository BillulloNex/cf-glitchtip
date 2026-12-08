import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const worker = "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: {
    proxy: {
      "/api": { target: worker, changeOrigin: true },
      "/mcp": { target: worker, changeOrigin: true },
    },
  },
});
