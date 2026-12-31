// Light or dark: the person's choice in this browser, else the device's setting.
const KEY = "workstream-theme", root = document.documentElement;
const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export function startTheme() {
  const device = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => { root.dataset.theme = saved() ?? (device.matches ? "dark" : "light"); };
  apply();
  device.addEventListener("change", apply);
}
export const isDark = () => root.dataset.theme === "dark";
export function toggleTheme() {
  root.dataset.theme = isDark() ? "light" : "dark";
  try { localStorage.setItem(KEY, root.dataset.theme); } catch { /* only this visit then */ }
}
