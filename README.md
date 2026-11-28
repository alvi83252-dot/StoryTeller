# Fortune

A dark, playful storytelling game for taking turns writing chapters and drawing illustrations. The frontend is a Vite + React app and can be deployed to Vercel.

## Run locally

Requires Node.js 20.19+ or 22.12+.

```sh
npm install
npm run dev
```

## Deploy to Vercel

Import this GitHub repository into Vercel. The checked-in [`vercel.json`](./vercel.json) configures the Vite build, `dist` output, and SPA fallback. No environment variables or hosted backend setup are required.

## Important: browser-local data only

Accounts, profiles, stories, drawings, drafts, and notifications are stored in the current browser profile's `localStorage`. This is not a shared multiplayer backend:

- Invite codes and links only work in the same browser profile where the story was created. Friends on other devices or browser profiles cannot access it.
- Accounts are local conveniences, not secure authentication. Data and password hashes are accessible to anyone with access to that browser profile; do not store sensitive information.
- Vercel hosts the app, but it does not store or synchronize user data.
- Turn deadlines use saved timestamps and are checked while the app is open and again when it is reopened. A browser cannot run a reliable timer or advance turns while it is closed, and a user controlling the device can change local data or the system clock.
- Browser storage is limited. Use **Settings → Full local backup** to save your local data and **Export stories** for a readable archive. Clearing browser site data removes the saved stories.
- Email notifications and cross-device realtime updates are not available in this local-only version.

## Scripts

- `npm run dev` — local development server
- `npm run build` — TypeScript check and production build
- `npm run lint` — Oxlint
- `npm run preview` — preview the production build
