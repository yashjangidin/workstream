import { signOut, type User } from "firebase/auth";
import { ChartColumn, ClipboardCheck, Download, House, LogOut, Menu, Moon, Settings as Gear, Sun, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { DOWNLOAD_URL, useLoad, type Overview as OverviewData } from "./api";
import { Corrections } from "./Corrections";
import { firebaseAuth } from "./firebase";
import { ago } from "./format";
import { Overview } from "./Overview";
import { Person } from "./Person";
import { Reports } from "./Reports";
import { Settings } from "./Settings";
import { Team } from "./Team";
import { isDark, toggleTheme } from "./theme";
import { Avatar, ErrorBoundary, Loading, Logo } from "./ui";

const PAGES = [["overview", "Overview", House], ["team", "Team", Users], ["reports", "Reports", ChartColumn], ["corrections", "Corrections", ClipboardCheck], ["settings", "Settings", Gear]] as const;
function useRoute() {
  const read = () => location.hash.replace(/^#\/?/, "").split("/");
  const [route, setRoute] = useState(read);
  useEffect(() => { const change = () => { setRoute(read()); window.scrollTo(0, 0); }; window.addEventListener("hashchange", change); return () => window.removeEventListener("hashchange", change); }, []);
  return route;
}

export function App({ user }: { user: User }) {
  const [page = "", id = ""] = useRoute(), [menu, setMenu] = useState(false), [, redraw] = useState(0);
  const overview = useLoad<OverviewData>("/v1/app/overview", 60), { data } = overview;
  const active = page === "person" ? "team" : PAGES.some(([name]) => name === page) ? page : "overview", title = PAGES.find(([name]) => name === active)![1];
  useEffect(() => { document.title = `${title} | Workstream`; }, [title]);
  const name = user.displayName || user.email || "Owner";
  return (
    <div className={`app-shell${menu ? " menu-open" : ""}`}>
      <div className="menu-shade" onClick={() => setMenu(false)} />
      <aside className="sidebar" onClick={event => { if ((event.target as Element).closest("a")) setMenu(false); }}>
        <a className="sidebar-brand" href="#/overview"><Logo />Workstream</a>
        <nav className="sidebar-nav" aria-label="Main">
          {PAGES.map(([key, label, Icon]) => <a href={"#/" + key} className={active === key ? "active" : ""} aria-current={active === key ? "page" : undefined} key={key}><Icon size={18} />{label}{key === "corrections" && Boolean(data?.pendingCorrections) && <span className="nav-badge" aria-label="waiting">{data!.pendingCorrections}</span>}</a>)}
        </nav>
        <div className="sidebar-foot">
          <nav className="sidebar-nav" aria-label="Windows app"><a href={DOWNLOAD_URL}><Download size={18} />Windows app</a></nav>
          <div className="sidebar-user"><Avatar id={user.uid} name={name} /><span>{name}<small>{data?.company.name}</small></span><button className="icon-button" type="button" aria-label="Sign out" title="Sign out" onClick={() => void signOut(firebaseAuth)}><LogOut size={17} /></button></div>
        </div>
      </aside>
      <main className="workspace">
        <header className="topbar">
          <button className="icon-button phone-only" type="button" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(true)}><Menu size={19} /></button>
          <strong>{data?.company.name ?? "Workstream"}</strong>
          {data && <small>{overview.error ? "Not updated since " + ago(data.generatedAt) : "Updated " + ago(data.generatedAt)}</small>}
          <button className="icon-button" type="button" aria-label={isDark() ? "Light colours" : "Dark colours"} title={isDark() ? "Light colours" : "Dark colours"} onClick={() => { toggleTheme(); redraw(n => n + 1); }}>{isDark() ? <Sun size={18} /> : <Moon size={18} />}</button>
        </header>
        <ErrorBoundary at={page + id}>
          <div className="page" key={active + id}>
            {active === "reports" ? <Reports /> : active === "corrections" ? <Corrections onAnswered={overview.reload} /> : active === "settings" ? <Settings section={id} user={user} onChanged={overview.reload} /> :
              page === "person" ? <Person id={id} onChanged={overview.reload} /> :
              !data ? <Loading error={overview.error} retry={overview.reload} /> : active === "team" ? <Team data={data} onChanged={overview.reload} /> : <Overview data={data} name={name} onChanged={overview.reload} />}
          </div>
        </ErrorBoundary>
      </main>
    </div>
  );
}
