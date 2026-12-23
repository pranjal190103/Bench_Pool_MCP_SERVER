import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// Builds one self-contained HTML file (scripts and styles inlined), which the
// MCP server serves as the ui:// resource. Hosts render it in a sandboxed iframe
// with no network access, so nothing may load from elsewhere.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "../server/public",
    emptyOutDir: false,
    rollupOptions: { input: "studio.html" },
  },
});
