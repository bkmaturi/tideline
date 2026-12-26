# Tideline

A private, offline planner for tasks, reminders and progress updates, built for iPad.
It's a single web app with no account and no server database. Your tasks are stored only on your device.

## Features
- **Today**: overdue, due today, in progress and completed today, with a progress bar
- **Quick add** that understands plain language: `Review report fri 3pm #work !p1`
  - Dates: `today`, `tomorrow`, `fri`, `next mon`, `next week`, `in 3 days`, `dec 31`, `31 dec`, `1/5`, `2027-01-05`
  - Times: `3pm`, `9:30am`, `15:00`, `noon`, `tonight`
  - Repeats: `daily`, `every weekday`, `weekly`, `monthly`
  - `#tag` and `!p1`/`!p2`/`!p3` for priority
- **Calendar**: month and week views. Drag a task to another day to reschedule it, or tap a day to add a task to it.
- **Task details**: notes, date and time, reminder, repeat, priority, tags and step-by-step subtasks
- **Progress updates**: a dated timeline for each task. Status changes and reschedules are logged automatically.
- **Reminders**: pop up inside the app while it's open. "Add to Apple Calendar" lets iPadOS remind you when the app is closed.
- **Backup**: export and restore a JSON file (save it to Files or iCloud Drive)
- Light and dark themes, and keyboard shortcuts (`N`, `/` or `⌘K` for quick add, `Esc` to close)

## Privacy and security
- Data lives in the app's on-device storage (IndexedDB). Nothing is sent anywhere.
- No third-party scripts, fonts or analytics. A strict Content-Security-Policy is set in `index.html` and `_headers`.
- Imported backups are checked and cleaned before use. All text is shown as plain text, never as HTML.
- The installed Home Screen app has its own storage, separate from Safari tabs. Always open Tideline from its Home Screen icon.

## Hosting privately (free): Cloudflare Pages + Cloudflare Access
1. Push this repository to a **private** GitHub repository.
2. At dash.cloudflare.com (free account): **Workers & Pages → Create → Pages → Connect to Git**, then pick this repository.
   - Framework preset: *None*
   - Build command: *(leave empty)*
   - Build output directory: `/`
3. Deploy. You get a URL like `https://tideline-xxx.pages.dev`.
4. Lock it to just you with **Zero Trust → Access → Applications → Add an application → Self-hosted**:
   - Domain: your `*.pages.dev` hostname
   - Policy: *Allow*, Include → *Emails* → your email address
   - Login method: *One-time PIN* (a code is emailed to you; no password to manage)
   - Session duration: up to 1 month, so you rarely need to sign in again
5. On the iPad, open the URL in **Safari**, sign in with the emailed code, then tap **Share → Add to Home Screen**.
   Open the new icon and sign in once more inside the installed app.

After that, the app works offline. Pushing changes to GitHub redeploys it automatically.
When you change app files, bump `CACHE` in `sw.js` so the iPad picks up the new version.

## Run locally (any computer)
```
python3 -m http.server 8000
```
Then open http://localhost:8000.
