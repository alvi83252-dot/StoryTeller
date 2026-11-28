# Fable

A multiplayer storytelling game for taking turns writing and drawing. The React app is deployed on Vercel; Supabase Auth, Postgres, Storage, and Realtime provide the persistent backend.

## Run locally

1. Use Node.js 20.19+ or 22.12+.
2. Create a Supabase project.
3. Apply [`supabase/migrations/20261128000000_storytelling.sql`](./supabase/migrations/20261128000000_storytelling.sql) with the Supabase CLI (`npx supabase link`, then `npx supabase db push`) or the SQL Editor. The migration enables `pg_cron`, provisions the tables, policies and storage buckets, publishes realtime tables, and schedules server-side turn expiry once per minute.
4. Copy `.env.example` to `.env.local` and fill in the project URL and publishable/anon key from **Supabase → Project Settings → API**:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-publishable-or-anon-key
   ```

5. In **Supabase → Authentication → URL Configuration**, set the local URL to `http://localhost:5173` and add your Vercel production URL to the redirect allow list.
6. Install and start the app:

   ```sh
   npm install
   npm run dev
   ```

Without Supabase environment variables, the app shows the deployment setup checklist instead of presenting a fake/demo backend.

## Deploy to Vercel

1. Import the GitHub repository into Vercel. The checked-in [`vercel.json`](./vercel.json) configures Vite’s production build and SPA fallback.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in **Vercel → Project → Settings → Environment Variables** for Production (and Preview/Development if needed).
3. Deploy. Vercel runs `npm run build` and serves `dist`.
4. Add the production and preview domains to the Supabase Auth redirect allow list.
5. Apply database migrations to the linked Supabase project before inviting players. The free/hosted project must have the `pg_cron` extension available and Realtime enabled.

Never put a Supabase `service_role` key in this frontend or in Vercel client-side environment variables. The browser only uses the publishable/anon key; database access is guarded by RLS and security-definer RPCs.

## Turn safety

Turn deadlines are stored as PostgreSQL timestamps. A scheduled `pg_cron` job expires due turns, records a skipped-turn event, and advances the fixed member order even when all browsers are closed. Submission and draft RPCs lock the room/turn rows, verify the authenticated player and deadline, and commit at most one contribution per turn. Logging out, refreshing, or closing a tab does not change a turn.

## Scripts

- `npm run dev` — local development server
- `npm run build` — TypeScript check and production build
- `npm run lint` — Oxlint
- `npm run preview` — preview the production build
