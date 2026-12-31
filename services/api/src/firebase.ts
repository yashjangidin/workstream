import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { readFileSync } from "node:fs";
import { config } from "./config.js";

const encoded = process.env.FIREBASE_ADMIN_CONFIG, file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
// Reading the key file here keeps an old machine-wide Google login from being used by mistake.
const credential = encoded ? cert(JSON.parse(encoded)) : file ? cert(JSON.parse(readFileSync(file, "utf8"))) : applicationDefault();
const app = getApps()[0] ?? initializeApp({ credential, projectId: config.FIREBASE_PROJECT_ID });
export const auth = getAuth(app);
export const db = getFirestore(app);
