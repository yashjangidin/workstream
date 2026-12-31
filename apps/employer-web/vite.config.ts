import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const pages = ["index", "privacy", "terms", "refunds", "delete-data"];
export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: Object.fromEntries(pages.map(page => [page, resolve(import.meta.dirname, page + ".html")])) } },
});
