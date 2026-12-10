# Daylist

A React + Vite to-do app with a shared Supabase task list. No sign-in is required.

## Install on your phone

Deploy the app to Vercel (or another HTTPS host) and open its URL on your phone:

- **Android:** In Chrome, open the browser menu and tap **Install app** or **Add to Home screen**.
- **iPhone/iPad:** In Safari, tap **Share** → **Add to Home Screen**.

The installed app needs an internet connection to sync tasks with Supabase.

## Run locally

1. Make sure the root `.env` has your Supabase Project URL and Publishable key:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project-id.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=your-public-publishable-key
   ```

   The local `.env` is git-ignored. `.env.example` is a safe template. The app also accepts the legacy `VITE_SUPABASE_ANON_KEY` variable. Restart the dev server after changing environment variables.
2. In your Supabase dashboard, open **SQL Editor**, paste and run the contents of [`supabase/schema.sql`](./supabase/schema.sql). This creates the tasks table and enables anonymous read/write access. It also adjusts the earlier signed-in schema if you already created that table.
3. Run:

   ```sh
   npm install
   npm run dev
   ```

## Public task list warning

No-login access means there is no way to identify or separate users. Anyone who can reach the app or use its public Supabase key can read, add, change, or delete every task in this table. Do not store private or sensitive information here. The Publishable key is intended for browser use; never put a Supabase **Secret** or legacy **service_role** key in a `VITE_` variable or browser code. Do not share your database connection string because it contains database credentials.
