import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
const value = (name: string) => import.meta.env[name] || "development-not-configured";
// This allows the local UI shell to render without credentials; Firebase blocks sign-in until real config is supplied.
const firebase = initializeApp({ apiKey: value("VITE_FIREBASE_API_KEY"), authDomain: value("VITE_FIREBASE_AUTH_DOMAIN"), projectId: value("VITE_FIREBASE_PROJECT_ID") });
export const firebaseAuth = getAuth(firebase);
// Only tools/practice.mjs sets this.
if (import.meta.env.VITE_AUTH_EMULATOR_URL) connectAuthEmulator(firebaseAuth, import.meta.env.VITE_AUTH_EMULATOR_URL, { disableWarnings: true });
