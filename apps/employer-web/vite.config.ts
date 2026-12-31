import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

/** Shown on the legal pages. The live build stops without them, so nobody publishes a policy with nobody behind it. */
const contact = { OPERATOR_NAME: process.env.OPERATOR_NAME, SUPPORT_EMAIL: process.env.SUPPORT_EMAIL };
const pages = ["index", "privacy", "terms", "refunds", "delete-data"];

export default defineConfig(({ command }) => {
  if (command === "build" && !(contact.OPERATOR_NAME && contact.SUPPORT_EMAIL)) throw new Error("Set OPERATOR_NAME and SUPPORT_EMAIL: the legal pages show them.");
  return {
    plugins: [react(), { name: "legal-contact", transformIndexHtml: html => html.replace(/%(OPERATOR_NAME|SUPPORT_EMAIL)%/g, (_, name: keyof typeof contact) => contact[name] ?? `[${name}]`) }],
    build: { rollupOptions: { input: Object.fromEntries(pages.map(page => [page, resolve(import.meta.dirname, page + ".html")])) } },
  };
});
