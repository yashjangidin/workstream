import { initializeApp } from "firebase/app";
import { browserLocalPersistence, connectAuthEmulator, initializeAuth } from "firebase/auth";

const value = (name: string) => import.meta.env[name] || "not-configured";
const app = initializeApp({ apiKey: value("VITE_FIREBASE_API_KEY"), authDomain: value("VITE_FIREBASE_AUTH_DOMAIN"), projectId: value("VITE_FIREBASE_PROJECT_ID") });
// Email and password only: this leaves out the pop-up sign-in code and its outside scripts.
export const firebaseAuth = initializeAuth(app, { persistence: browserLocalPersistence });
// Only tools/practice.mjs sets this.
if (import.meta.env.VITE_AUTH_EMULATOR_URL) connectAuthEmulator(firebaseAuth, import.meta.env.VITE_AUTH_EMULATOR_URL, { disableWarnings: true });
