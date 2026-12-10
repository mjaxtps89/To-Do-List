# Stella's To-Do-Lists

A React + Vite to-do app with a shared Supabase task list. No sign-in is required.

## Install on your phone

Deploy the app to Vercel (or another HTTPS host) and open its URL on your phone:

- **Android:** In Chrome, tap the **Install** button in the app header, or open the browser menu and tap **Install app**.
- **iPhone/iPad:** In Safari, tap **Share** → **Add to Home Screen**.

This installs the website as a PWA; it does not download an APK from an app store. If the install option is missing, open the deployed HTTPS site directly in Chrome or Safari (not an in-app browser) and use the browser menu/share steps above.

The installed app needs an internet connection to sync tasks with Supabase.
The app shell is cached for opening the interface offline, but tasks are not stored offline.

## RSS feed and link previews

On Vercel, the public RSS feed is available at `/api/feed` and includes up to 50
recent tasks. Set `PUBLIC_APP_URL` to the canonical HTTPS origin of your deployment
to use it for the feed and absolute link-preview URLs.

The RSS feed is public, just like the shared task list. Anyone with the feed URL
can read task titles, categories, priorities, completion status, and due dates.
Do not add private or sensitive task details.

Open Graph and Twitter metadata use the app icon for link previews.

## Run locally

1. Make sure the root `.env` has your Supabase Project URL and Publishable key:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project-id.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=your-public-publishable-key
   ```

   The local `.env` is git-ignored. `.env.example` is a safe template. The app also accepts the legacy `VITE_SUPABASE_ANON_KEY` variable. Restart the dev server after changing environment variables.
2. In your Supabase dashboard, open **SQL Editor**, paste and run the contents of [`supabase/schema.sql`](./supabase/schema.sql). This creates or updates the tasks table, including local due times and alarm settings, and enables anonymous read/write access. It also adjusts the earlier signed-in schema if you already created that table.
3. Run:

   ```sh
   npm install
   npm run dev
   ```

Task alarms use your device's local date and time and require browser notification permission. They can alert while Daylist is open; notifications when the app and browser are closed require a push-notification server, which is not configured in this project.

## Public task list warning

No-login access means there is no way to identify or separate users. Anyone who can reach the app or use its public Supabase key can read, add, change, or delete every task in this table. Do not store private or sensitive information here. The Publishable key is intended for browser use; never put a Supabase **Secret** or legacy **service_role** key in a `VITE_` variable or browser code. Do not share your database connection string because it contains database credentials.
