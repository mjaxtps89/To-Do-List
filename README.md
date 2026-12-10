# Stella's To-Do-Lists

A React + Vite to-do app with a shared Supabase task list. No sign-in is required.

## Install on your phone

Deploy the app to Vercel (or another HTTPS host) and open its URL on your phone:

- **Android:** In Chrome, tap the **Install** button in the app header, or open the browser menu and tap **Install app**.
- **iPhone/iPad:** In Safari, tap **Share** → **Add to Home Screen**.

This installs the website as a PWA; it does not download an APK from an app store. The local development server (`localhost` or `127.0.0.1`) is not the phone install link, and a computer's localhost address cannot be opened from a phone. Deploy the production app to an HTTPS host, then open that deployed HTTPS URL directly in Chrome or Safari (not an in-app browser) and use the browser menu/share steps above.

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

## Background task alarms

When Daylist is open, alarms play an in-app chime and show a reminder banner; use **Test sound** in the task form to check browser audio and device media volume. Browser notification permission is only needed for OS notifications. Receiving alarms while the app is closed or the phone is locked additionally requires the Web Push and Supabase scheduler setup below. The phone must be powered on and online; Android controls notification sound, Do Not Disturb, and battery restrictions, which this app cannot override.

To configure push delivery:

1. Generate a VAPID key pair locally:

   ```sh
   npm run generate-vapid-keys
   ```

   Keep the private key secret. Do not commit it or put it in a `VITE_` variable.
2. In Vercel project settings, add these environment variables, then redeploy:
   - `SUPABASE_URL`: your Supabase project URL.
   - `SUPABASE_SERVICE_ROLE_KEY`: the Supabase service-role/secret key. Server-side only; never use a `VITE_` name.
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: the generated key pair.
   - `VAPID_SUBJECT`: a contact such as `mailto:you@example.com`.
   - `PUSH_CRON_SECRET`: generate a random secret with `openssl rand -hex 32`.
3. Run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor to add the private push-subscription table and reminder fields.
4. In Supabase **Vault**, create secrets named `daylist_push_url` (value: `https://YOUR-VERCEL-DOMAIN.vercel.app/api/send-reminders`) and `daylist_push_cron_secret` (value: the same `PUSH_CRON_SECRET` used in Vercel). Then run [`supabase/push-scheduler.sql`](./supabase/push-scheduler.sql) **once** in Supabase SQL Editor. Ensure `pg_cron`, `pg_net`, and Vault are enabled for the project. Add secrets through Vault rather than putting their values in the SQL script.
5. Open the deployed app on the phone, allow notifications, then create or edit and save alarms. Existing alarms need to be edited and saved once so they are assigned to this phone.

Push delivery is checked once per minute. For sound, enable notifications for the installed app/Chrome in Android settings and check notification volume and Do Not Disturb. If a notification still does not arrive, verify the Vercel environment variables and Supabase Cron job run history.

## Public task list warning

No-login access means there is no way to identify or separate users. Anyone who can reach the app or use its public Supabase key can read, add, change, or delete every task in this table. Do not store private or sensitive information here. The Publishable key is intended for browser use; never put a Supabase **Secret** or legacy **service_role** key in a `VITE_` variable or browser code. Do not share your database connection string because it contains database credentials.
