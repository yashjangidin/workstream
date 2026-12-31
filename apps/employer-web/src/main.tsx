import { onAuthStateChanged, type User } from "firebase/auth";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { forgetAll } from "./api";
import { App } from "./App";
import "./app.css";
import { AuthPage } from "./AuthPage";
import { firebaseAuth } from "./firebase";
import { startTheme } from "./theme";
import { Loading, ToastProvider } from "./ui";

startTheme();
function Root() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => onAuthStateChanged(firebaseAuth, value => { forgetAll(); setUser(value); }), []);
  if (user === undefined) return <Loading />;
  return user ? <App user={user} key={user.uid} /> : <AuthPage />;
}
createRoot(document.getElementById("root")!).render(<ToastProvider><Root /></ToastProvider>);
