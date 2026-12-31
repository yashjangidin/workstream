import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function loadProjectEnvironment() {
  // .env holds the live project: never mix it into a run on the local emulators.
  if (process.env.FIRESTORE_EMULATOR_HOST) return;
  const here = dirname(fileURLToPath(import.meta.url));
  const file = [resolve(here, "../../../.env"), resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")].find(existsSync);
  if (!file) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
}
loadProjectEnvironment();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  APP_BASE_URL: z.string().url().default("http://localhost:5173"),
  FIREBASE_PROJECT_ID: z.string().min(1).optional(),
  AGENT_DOWNLOAD_URL: z.string().url().optional(),
  HEARTBEAT_INTERVAL: z.coerce.number().int().positive().default(60),
  OFFLINE_TIMEOUT: z.coerce.number().int().positive().default(300),
}).refine(value => value.NODE_ENV !== "production" || value.FIREBASE_PROJECT_ID, "FIREBASE_PROJECT_ID is required in production");
export const config = schema.parse(process.env);
