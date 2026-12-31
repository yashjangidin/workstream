# Workstream

Work time for teams. Employees run a small timer on Windows; the owner sees who works, hours, idle time and reports on the website.

It records when the timer runs and when the mouse and keyboard are not used. It never records the screen, keys, clipboard, apps or websites.

| Part | Where |
|---|---|
| Website for the owner (React) | `apps/employer-web` |
| Windows app for employees (.NET 8, WPF) | `apps/employee-agent` |
| Server (Fastify, Firebase Auth and Firestore) | `services/api` |
| Time and date rules shared by server and tests | `packages/domain` |

## How time is kept

- The Windows app is the source of truth. It writes every start, stop and idle moment to a small database on the PC first, then sends it. Without internet it goes on counting and sends everything later, in order and only once.
- Worked time = timer time minus idle time. Every number on the website, in reports and in emails comes from `services/api/src/operational-data.ts`.
- All rules (idle, forgotten timer, daily stop, office hours, goal) belong to the company or to one person: `scheduleOf` in `services/api/src/schemas.ts`.
- Website and app only talk to the server. The database is closed to everyone else (`infrastructure/firestore/firestore.rules`).

## Try it

Needs Node 22, Java 21, the Firebase CLI and the .NET 8 SDK. Everything runs on this PC with made-up data and cannot reach the live project.

```
npm install
npm run practice          the website, the server and a made-up company
npm run practice:agent    the Windows app, connected to it
```

## Check it

```
npm run typecheck
npm run test:full         server and time rules, on a local database
npm run test:agent        the Windows app's engine: offline, sleep, crashes, two computers
npm audit
```

## Publish it

1. Settings are listed in `.env.example`. They live at the hosts, never in this repository.
2. Database: `firebase deploy --only firestore`. Do this first when `infrastructure/firestore` changed.
3. A push to `main` publishes the server and the website.
4. Windows app: raise `Version` in `Workstream.Agent.csproj`, then `npm run build:installer`, install `artifacts/installer/WorkstreamSetup.exe` on a test PC, and add it to a new GitHub release under the same file name. The download button always gives the latest release.

Old Windows apps (0.2.x) keep working with the new server. To go back, publish the commit before.
