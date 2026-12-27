# Stella's To-Do-Lists

A React + Vite to-do app with a shared Supabase task list, sign-in/sign-up, and an admin approval portal.

## Install on your phone

Deploy the app to Vercel (or another HTTPS host) and open its URL on your phone:

- **Android:** In Chrome, tap the **Install** button in the app header, or open the browser menu and tap **Install app**.
- **iPhone/iPad:** In Safari, tap **Share** → **Add to Home Screen**.

This installs the website as a PWA; it does not download an APK from an app store. The local development server (`localhost` or `127.0.0.1`) is not the phone install link, and a computer's localhost address cannot be opened from a phone. Deploy the production app to an HTTPS host, then open that deployed HTTPS URL directly in Chrome or Safari (not an in-app browser) and use the browser menu/share steps above.

The installed app needs an internet connection to sync tasks and personal systems with Supabase.
The app shell is cached for opening the interface offline. Notepad and Flashcards
also cache their own data and queued edits in browser local storage; those caches
are not encrypted and are not shared across devices.

## RSS feed and link previews

On Vercel, the public RSS feed is available at `/api/feed` and includes up to 50
recent tasks. Set `PUBLIC_APP_URL` to the canonical HTTPS origin of your deployment
to use it for the feed and absolute link-preview URLs.

The RSS feed is public, just like the shared task list. Anyone with the feed URL
can read task titles, categories, priorities, completion status, and due dates
and times. Do not add private or sensitive task details. Each feed item links
back to its row in the app (`/#task-<id>`), and the footer has an **RSS feed** link.

Open Graph and Twitter metadata use the app icon for link previews. When
`PUBLIC_APP_URL` (or Vercel's project URL) is set, the build rewrites the preview
URL and image to absolute HTTPS addresses.

The installed PWA also exposes long-press shortcuts for **Add task** and
**Today** using the manifest's `shortcuts`.

## Run locally

1. Make sure the root `.env` has your Supabase Project URL and Publishable key:

   ```dotenv
   VITE_SUPABASE_URL=https://your-project-id.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=your-public-publishable-key
   ```

   If `.env` does not exist, copy `.env.example` to create it; otherwise, add the needed values without overwriting existing project keys. The local `.env` is git-ignored. The app also accepts the legacy `VITE_SUPABASE_ANON_KEY` variable. Restart the dev server after changing variables.
2. In Supabase **Authentication → Providers**, enable **Email** and turn off **Confirm email** to use password-only signup and login without verification emails or OTP. Sign-up collects email, a unique username, display name, birthday, password, and password confirmation. Usernames are 3–24 lowercase letters, numbers, or underscores. Sign in with email and password. Supabase Auth stores the account, and a database trigger saves its username and profile details in `public.profiles`; new accounts remain pending until an admin approves them.
3. Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the deployment environment for the browser app, and add `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` for admin and server features. Use values from the same Supabase project. Redeploy after changing environment variables because Vite embeds the `VITE_` values at build time. Keep the service-role key server-only; never prefix it with `VITE_`, commit it, or expose it in browser code. No SMTP settings or email provider are needed.
4. Run the latest [`supabase/schema.sql`](./supabase/schema.sql) in Supabase **SQL Editor**. It creates/updates the app tables and enforces row-level security for approved users, adds unique usernames and signup details to `public.profiles`, and removes the old email OTP tables/functions. Existing accounts are assigned usernames based on their email name; the admin user list shows these usernames.
5. Apply the full schema to make `zmyujatawng@gmail.com` the sole super admin. Existing admin roles are demoted; this email is promoted and approved if the profile already exists, or receives super-admin access when it signs up after the schema is applied. Sign in through the regular email-and-password form; the Admin portal appears only for the super-admin account. The admin portal can approve, reject, suspend, or delete users, but cannot create another admin. The super-admin account cannot be suspended or deleted through the portal.
6. Keep `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` configured in Vercel for server-side admin management. For local admin features, add those server-only values to `.env` and run `npm run dev`; Vite serves the local `/api` routes without requiring Vercel login. The service-role key must remain server-side.

7. Run the frontend:

   ```sh
   npm install
   npm run dev
   ```

   `npm run dev` starts Vite with the frontend and local API routes. It does not require Vercel CLI login.

The interface uses local shadcn/ui Button and Card components, Tailwind CSS,
and Lucide icons. Vercel Analytics is mounted in the app entry point; enable Web
Analytics in the Vercel project dashboard to collect production usage data.
RSS, PWA installation, and Open Graph metadata are also supported.

Personal systems sync through Supabase and are private to the signed-in account. Their row-level security policies only allow approved users to read or change their own records.

## Budget Tracker

The Budget Tracker stores income and expenses in Supabase. Phase 1 includes an
MMK-default dashboard with date filters, income/expense comparisons, customizable
income and expense categories with subcategories, searchable and sortable
transaction history, monthly category budgets, savings goals, recurring
transactions, and CSV export. Categories and transactions are private to each
approved account; deleting a custom category leaves historical transaction
labels intact.

Run the latest `supabase/schema.sql` to add the category table and transaction
fields. Existing transaction amounts are preserved as USD; new transactions
default to MMK. The dashboard keeps currencies separate and does not convert
between them. Recurring entries are processed when an approved user opens the
tracker, with missed occurrences recorded against their scheduled dates.
Accounts, bills, debts, currency conversion, and AI features are not part of
this phase.

## Calendar

The Calendar includes dashboard, day, week, work-week, month, year, and agenda
views; event and meeting management; customizable categories; participant and
attachment links; conflict warnings; drag-to-reschedule; recurring events with
per-occurrence exceptions; tasks with priorities, deadlines, recurrence, and
checklists; time blocks; in-app reminders; important dates; and calendar
preferences. It also supports ICS import/export, CSV reports, browser
print-to-PDF, and displays recurring budget due dates without creating duplicate
budget transactions.

Run the latest [`supabase/schema.sql`](./supabase/schema.sql) in Supabase SQL
Editor before opening the upgraded Calendar. All calendar tables are
user-scoped and protected by row-level security. In-app reminders and optional
browser notifications are checked while the Calendar is open; they are not
guaranteed to arrive when the app is closed. ICS exchange is available, but
Google/Outlook OAuth synchronization and file uploads are not configured.
AI scheduling features are intentionally excluded: they require a model
provider and its own usage limits/credentials, so unlimited token-free AI is
not available in this app.

## Notepad

The Notepad workspace provides a dashboard, note search and sorting, grid/list
views, nested folders, categories, colored tags and notes, favorites, pinning,
archive and trash with restore, Markdown editing with formatting tools and
sanitized preview, checklists with due dates and priorities, reusable built-in
and custom templates, private file attachments, version history, backlinks,
Calendar event links, checklist-to-Calendar task conversion, and manual
Flashcard creation. Notes auto-save, recover a local draft, and queue edits
made while offline; conflicting offline edits require choosing the local or
cloud version.
Notes load in batches of 500, with a control to fetch additional notes.

Run the latest [`supabase/schema.sql`](./supabase/schema.sql) in Supabase SQL
Editor before using the upgraded Notepad. Its tables use approved-user
row-level security, and attachments are stored in the private `notepad-files`
bucket. Import supports Markdown, plain text, and Notepad JSON backups.
Individual notes export as Markdown, plain text, HTML, or JSON; visible notes
can be exported as a JSON backup, and print can save a note as PDF.

The editor uses Markdown source and rendered preview rather than a WYSIWYG
editor. Offline drafts are stored in this browser’s local storage and are not
encrypted or shared with other devices until synced. DOCX import/export,
password-locked notes, automated trash cleanup, and inline attachment previews
are not configured. AI features are intentionally excluded.

## Flashcards

Flashcards provides private decks and cards, custom categories/tags, favorites,
difficulty tracking, examples and explanations, private image/audio attachments,
search, filters, sorting, duplicate/move/archive/trash/restore, reusable
templates, and CSV/JSON/plain-text import and export. The dashboard tracks
review activity, goals, streaks, accuracy, study time, due cards, and per-deck
progress. Study modes include standard flip cards, memorization, multiple
choice, written self-assessment, true/false, and matching. Review ratings drive
spaced repetition, and each answer is saved with its session history.

Run the latest [`supabase/schema.sql`](./supabase/schema.sql) in Supabase SQL
Editor before using Flashcards or its private `flashcard-media` bucket. Existing
cards are migrated into decks using their previous deck name. Row-level
security keeps decks, cards, templates, settings, sessions, and review history
private to each approved account. Flashcards can schedule study sessions in
Calendar, and Notepad can convert a note into a card.

Offline changes are cached in this browser’s local storage and queued for sync;
conflicts require choosing the local or cloud copy. The local cache is not
encrypted. Reminders are checked only while Flashcards is open. XLSX/Anki
packages and PDF export are not supported; use CSV or JSON backups instead.
AI-generated study content and recommendations are intentionally excluded.

## Member profiles

Approved users can open **Member profiles** to create and edit a display name,
profile picture, bio, contact detail, favorite activities, and TikTok profile
URL. These profile details are visible only to approved, signed-in app members;
contact information is optional and is shared with those members if entered.
Profile pictures are stored in a private Supabase Storage bucket and served
with signed URLs.

Run the latest [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase
SQL Editor to create the profile table, private picture bucket, and member-only
policies.

## Background task alarms

When Daylist is open, alarms play an in-app chime and show a reminder banner; use **Test sound** in the task form to check browser audio and device media volume. Browser notification permission is only needed for OS notifications. Receiving alarms while the app is closed or the phone is locked additionally requires the Web Push and Supabase scheduler setup below. The phone must be powered on and online; Android controls notification sound, Do Not Disturb, and battery restrictions, which this app cannot override.

Alarms follow the browser/device's local clock. The task form shows the detected
time zone, in-app timers re-check the clock every 15 seconds (including after
the tab wakes or the time zone/DST changes), and the time zone is stored with
the push subscription so the closed-app scheduler uses the same clock. If the
device time zone changes while the app is closed, reopen the app once to refresh
the saved zone. The website/PWA cannot create an alarm in the phone's Clock app
or bypass silent/Do Not Disturb mode; it can only schedule web notifications.

### Native Android alarms

In the installed Android app, enabling Alarm schedules a **one-time local
alarm** for the task's date and time. It uses Android's exact alarm service and
does not need internet access when it rings. The app asks for notification
permission and exact-alarm access when needed. Editing the task reschedules the
alarm; disabling, completing, or deleting the task cancels it. The website/PWA
and iOS continue to use web reminders and cannot schedule local Android alarms.

To run the native Android app, install Android Studio with its Android SDK and
JDK, and use Node.js 24 or newer. From this project directory run:

```sh
npm run android:sync
npm run android:open
```

In Android Studio, select a device or emulator and run the app. Tasks must be
saved from the native Android app for it to schedule a local alarm; alarms
created on the website are not copied to the Android app.

### What the browser can and cannot do

| Situation | Result |
| --- | --- |
| App open | In-app chime and reminder banner. |
| App closed or screen locked, phone online | Web Push notification, usually within one minute. |
| Phone offline or powered off at the alarm time | Web Push is queued for `PUSH_TTL_SECONDS` and delivered after the phone reconnects; it arrives late. A local Android alarm rings offline while the phone is on. No phone alarm can ring while the phone is powered off. |
| Android alarm while screen is locked | The local alarm posts a high-priority, audible notification. Allow notifications and exact alarms, and check Android's alarm volume, notification channel, and Do Not Disturb settings. |
| Alarm while offline on website/PWA or iOS | The website cannot deliver a web reminder without a connection. |
| Silent mode, Do Not Disturb, notification sound, battery saver | Controlled by the phone's OS, not by the app. |

On Android, local alarms use the Android app's **Task alarms** notification
channel; allow it to make a sound and check alarm volume and Do Not Disturb.
Web Push notifications still depend on the browser and internet access. Use
**Test notification** in the task form to confirm web-push delivery.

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
   - `PUSH_TTL_SECONDS` (optional): how long the push service keeps an undelivered reminder for an offline phone. Defaults to `21600` (6 hours).
3. Run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor to add the private push-subscription table, reminder fields, and the per-device time zone used by the scheduler.
4. In Supabase **Vault**, create secrets named `daylist_push_url` (value: `https://YOUR-VERCEL-DOMAIN.vercel.app/api/send-reminders`) and `daylist_push_cron_secret` (value: the same `PUSH_CRON_SECRET` used in Vercel). Then run [`supabase/push-scheduler.sql`](./supabase/push-scheduler.sql) **once** in Supabase SQL Editor. Ensure `pg_cron`, `pg_net`, and Vault are enabled for the project. Add secrets through Vault rather than putting their values in the SQL script.
5. Open the deployed app on the phone, allow notifications, then create or edit and save alarms. Existing alarms need to be edited and saved once so they are assigned to this phone.

Push delivery is checked once per minute. For sound, enable notifications for the installed app/Chrome in Android settings and check notification volume and Do Not Disturb. If a notification still does not arrive, verify the Vercel environment variables and Supabase Cron job run history.

## Access control notes

- Sign-in uses email and password through Supabase Auth. New accounts remain pending until an admin approves them.
- New sign-ups are created with `pending` status and cannot access tasks until an admin approves them.
- Approved users can read/add/edit/delete tasks in the shared list (same shared workspace model as before, but now gated).
- The Publishable key is intended for browser use; never put a Supabase **Secret** or legacy **service_role** key in a `VITE_` variable or browser code. Do not share your database connection string because it contains database credentials.
- For real per-user private task lists, tasks would also need an owner (`user_id`) and per-user RLS policies (not included in this change).
