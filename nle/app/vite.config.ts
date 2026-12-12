import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        // Keep infrequently used codecs off the startup path. Stable runtime
        // chunks are reusable across editor updates.
        manualChunks(id) {
          if (id.includes("/node_modules/mediabunny/")) return "media-codecs";
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-runtime";
          if (id.includes("/node_modules/@radix-ui/")) return "controls";
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
});
