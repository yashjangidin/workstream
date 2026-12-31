import { ArrowRight, Clock, Download, Eye, EyeOff, FileText, WifiOff } from "lucide-react";
import { sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword } from "firebase/auth";
import { useState } from "react";
import { DOWNLOAD_URL, request } from "./api";
import { firebaseAuth } from "./firebase";
import { Logo, Squiggle, useSave } from "./ui";

const TITLE = { signin: "Sign in", signup: "Create your company", reset: "Set a new password" };
const WRONG = "The email or password is not right.";
const MESSAGES: Record<string, string> = {
  "auth/invalid-credential": WRONG, "auth/wrong-password": WRONG, "auth/user-not-found": WRONG, "auth/invalid-email": "Check the email address.",
  "auth/too-many-requests": "Too many attempts. Wait a few minutes and try again.", "auth/network-request-failed": "No connection. Check your internet and try again.",
};
export const authError = (error: unknown) => new Error(MESSAGES[(error as { code?: string }).code ?? ""] ?? ((error as { code?: string }).code ? "This did not work. Please try again." : (error as Error).message));

export function AuthPage() {
  const [mode, setMode] = useState<keyof typeof TITLE>("signin"), [visible, setVisible] = useState(false), [sent, setSent] = useState(false);
  const go = (next: keyof typeof TITLE) => { setMode(next); setSent(false); clear(); };
  const { busy, error, onSubmit, clear } = useSave(async form => {
    const email = String(form.get("email")).trim().toLowerCase(), password = String(form.get("password") ?? "");
    try {
      if (mode === "reset") {
        // Never says whether an account exists.
        await sendPasswordResetEmail(firebaseAuth, email).catch(reason => { if (reason.code !== "auth/user-not-found") throw reason; });
        return setSent(true);
      }
      if (mode === "signup") await request("/v1/signup", "POST", { companyName: form.get("companyName"), ownerName: form.get("ownerName"), email, password, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, false);
      const { user } = await signInWithEmailAndPassword(firebaseAuth, email, password);
      if (mode === "signup") await sendEmailVerification(user).catch(() => undefined); // can be sent again under Settings
    } catch (reason) { throw authError(reason); }
  });
  return (
    <main className="auth-split">
      <section className="auth-story">
        <div className="auth-brand"><Logo size={44} /><span>Workstream</span></div>
        <div>
          <h1>See your team's work time clearly</h1><Squiggle />
          <ul><li><Clock size={18} /> One timer on every computer</li><li><WifiOff size={18} /> Keeps counting without internet</li><li><FileText size={18} /> Hours and reports without spreadsheets</li></ul>
          <div className="auth-download">
            <a className="primary-button" href={DOWNLOAD_URL}><Download size={18} />Download for Windows</a>
            <p>For employees. No login needed, only the setup code from your employer.</p>
          </div>
        </div>
        <p>No screenshots. No key logging. Your team can see what is recorded.</p>
      </section>
      <section className="auth-form">
        <h2>{TITLE[mode]}</h2>
        {mode === "reset" && sent ? <div className="banner"><span>If this email has an account, a link to set a new password is on its way. Check Spam too.</span></div> : (
          <form className="stack" key={mode} onSubmit={onSubmit}>
            {mode === "signup" && <>
              <label className="field"><span>Company name</span><input name="companyName" autoComplete="organization" minLength={2} maxLength={120} required /></label>
              <label className="field"><span>Your name</span><input name="ownerName" autoComplete="name" minLength={2} maxLength={120} required /></label>
            </>}
            <label className="field"><span>Email</span><input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
            {mode !== "reset" && <label className="field"><span>Password</span><span className="password-field">
              <input name="password" aria-label="Password" type={visible ? "text" : "password"} autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={mode === "signup" ? 8 : undefined} maxLength={128} required />
              <button type="button" aria-label={visible ? "Hide password" : "Show password"} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
            </span>{mode === "signup" && <small>8 characters or more</small>}</label>}
            {error}
            {mode === "signup" && <small>By creating a company you accept the <a href="/terms.html">terms</a> and the <a href="/privacy.html">privacy policy</a>. Tell your team before you start recording their time.</small>}
            <button className="primary-button" type="submit" disabled={busy}>{busy ? "Please wait, up to a minute" : mode === "reset" ? "Send password link" : TITLE[mode]}{!busy && <ArrowRight size={16} />}</button>
          </form>
        )}
        <div className="auth-links">
          {mode === "signin" ? <><button className="link-button" type="button" onClick={() => go("reset")}>Forgot password?</button><button className="link-button" type="button" onClick={() => go("signup")}>Create a company</button></> : <button className="link-button" type="button" onClick={() => go("signin")}>Back to sign in</button>}
        </div>
        <nav className="legal-links" aria-label="Legal"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a><a href="/refunds.html">Refunds</a><a href="/delete-data.html">Delete my data</a></nav>
      </section>
    </main>
  );
}
