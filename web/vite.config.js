import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist"
  },
  server: {
    proxy: {
      "/api": `http://localhost:${process.env.API_PORT || 3001}`
    }
  }
});
