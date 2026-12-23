import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// Builds one self-contained HTML file (scripts and styles inlined), which the
// Django app serves as the ui:// resource (backend/talent/ui/studio.html). Hosts render it in a sandboxed iframe
// with no network access, so nothing may load from elsewhere.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: "../backend/talent/ui",
    emptyOutDir: false,
    rollupOptions: { input: "studio.html" },
  },
});
