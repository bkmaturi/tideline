<p align="center">
  <img src="docs/banner.png" alt="Tideline — Plan it. Track it. See how far you've come." width="100%">
</p>

<p align="center">
  <a href="https://bkmaturi.github.io/tideline/"><b>Open Tideline →</b></a>
  &nbsp;·&nbsp; <a href="#install-it-anywhere">Install</a>
  &nbsp;·&nbsp; <a href="#highlights">Highlights</a>
  &nbsp;·&nbsp; <a href="#privacy">Privacy</a>
</p>

<p align="center">
  <img alt="Works offline" src="https://img.shields.io/badge/works-offline-0F766E">
  <img alt="No tracking" src="https://img.shields.io/badge/tracking-none-0F766E">
  <img alt="No account" src="https://img.shields.io/badge/account-not%20needed-0F766E">
  <img alt="Installable PWA" src="https://img.shields.io/badge/PWA-installable-F59E0B">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-2DD4BF">
  <img alt="Vanilla JS" src="https://img.shields.io/badge/made%20with-HTML%20%C2%B7%20CSS%20%C2%B7%20JS-16181D">
</p>

---

## Why "Tideline"?

A **tideline** is the mark the sea leaves on the shore: the line that shows how far the water reached.

Tideline does the same for your work. Every task keeps a timeline of updates, steps and status changes, so you can always look back and see **how far you've come**, not just what's left. The icon tells that story too: a path of finished checkpoints rising to the next goal, with the tide coming in beneath it.

Plans come in waves. Tideline keeps them calm.

## Highlights

**🔒 Private by design**
Your tasks never leave your device. There's no account, no server database, no analytics and no third-party code. The app can't send your data anywhere, even if it wanted to.

**✍️ Type like you talk**
`Review report fri 3pm @work !p1` becomes a task in your Work calendar, due Friday at 3 PM, high priority. `Pay rent jan 15 @bills $1200` goes to Bills with its amount. Tideline also understands `tomorrow`, `next mon`, `in 3 days`, `dec 31`, `noon`, `every weekday` and more.

**🎙️ …or just say it**
Tap the mic and say *"Submit report next Friday at 3 pm, hashtag work, priority high"*. Tideline fills in the date, time, tag and priority for you to check, then you tap **Add**.

**🌊 A progress timeline on every task**
Post updates like *"Draft done, waiting on feedback"*. Status changes and reschedules are logged automatically, so each task tells its own story.

**💳 Virtual calendars, like cards in a wallet**
Keep separate calendars for Work, Bills, Vacation or anything else, then see them all together in one. The Calendar screen shows each one as a card with what's next and how far along you are. Bills can carry amounts, so the card shows what's still due this month. Tap a card to see just that calendar, or pick one to always open with.

**📅 A calendar you can drag**
Month and week views. Drag a task onto another day to reschedule it, or tap a day to plan it. Hide the sidebar for a full-screen calendar.

**⏰ Reminders that actually reach you**
Alerts pop up in the app while it's open. One tap sends a task to your **calendar app** (Apple, Google or Outlook), so your device reminds you even when Tideline is closed.

**🔄 Sync between your devices, with no account**
Send a sync file from one device to another (AirDrop is perfect between Apple devices) and tap **Merge from file**. Nothing is overwritten: new tasks from both sides are kept, and for every detail of a task the most recent edit wins. Edit the date on your iPad and the title on your phone, and you get both.

**✈️ Works offline, installs like an app, anywhere**
iPad, iPhone, Android, Mac, Windows or Linux: install it from the browser and it opens in its own window with its own icon. No internet needed after the first visit, and no app store.

**🪶 Tiny and dependency-free**
Plain HTML, CSS and JavaScript: no frameworks, no build step and nothing to update. The whole app is about 40 KB to download (smaller than most single photos).

## A look inside

<table>
  <tr>
    <td width="50%"><img src="docs/today.png" alt="Today view with progress bar"><br><sub><b>Today</b>: overdue, due today and in progress, at a glance</sub></td>
    <td width="50%"><img src="docs/calendar.png" alt="Month calendar"><br><sub><b>Calendar</b>: your calendars as cards, drag tasks between days</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/task.png" alt="Task details with steps and updates"><br><sub><b>Task details</b>: steps, reminders, repeats and the progress timeline</sub></td>
    <td width="50%"><img src="docs/dark.png" alt="Dark mode on a tablet in portrait"><br><sub><b>Dark mode</b>: tablet portrait layout</sub></td>
  </tr>
</table>

<sub>Screenshots use the app's built-in sample tasks.</sub>

## Install it anywhere

Open **[bkmaturi.github.io/tideline](https://bkmaturi.github.io/tideline/)**, then:

| Device | How to install |
|---|---|
| **iPad / iPhone** | In **Safari**: **Share** → **Add to Home Screen** |
| **Android** | In **Chrome**: menu **⋮** → **Install app** (or **Add to Home screen**) |
| **Mac** | In **Safari**: **File** → **Add to Dock** · in **Chrome / Edge**: the install icon in the address bar |
| **Windows / Linux** | In **Chrome / Edge**: the install icon in the address bar, or menu → **Install Tideline** |

That's it. It works offline from now on.

> 💡 Each device keeps its own private copy of your tasks. To bring devices together, use **Settings → Sync between devices**.

## Syncing devices

1. On the device with the changes: **Settings → Send to another device** → AirDrop (or Quick Share, email, Files…).
2. On the other device: save the file, then **Settings → Merge from file** and pick it.
3. To make both devices match, send the merged file back the same way.

How the merge decides:

| If… | Then… |
|---|---|
| Each device added different tasks | Both devices get all of them |
| Different details of one task were edited (date here, title there) | Both edits are kept |
| The same detail was edited on both | The most recent edit wins |
| Each device added steps or progress updates | All of them are kept |
| A task was deleted on one device | It's deleted on the other too, unless it was edited there *after* the delete |
| The same file is merged twice | Nothing changes |
| Calendars were renamed, added or deleted | Same rules: the latest change to each calendar wins |

## Quick-add cheat sheet

| Type | Meaning |
|---|---|
| `today`, `tomorrow`, `tonight` | Relative days |
| `fri`, `next mon`, `next week`, `in 3 days` | Upcoming days |
| `dec 31`, `31 dec`, `1/5`, `2027-01-05` | Specific dates |
| `3pm`, `9:30am`, `15:00`, `noon` | Times (reminder added automatically) |
| `daily`, `every weekday`, `weekly`, `monthly` | Repeats |
| `#work` | Tag |
| `!p1` `!p2` `!p3` | Priority: high, medium, low |
| `@bills`, `@work` | Which calendar (the start of the name is enough) |
| `$1200`, `₹500`, `45 dollars` | Amount, for calendars that track amounts |
| 🎙️ *"hashtag work"*, *"priority high"*, *"in the bills calendar"* | The spoken versions work too |

**Keyboard:** `N`, `/` or `⌘K` opens quick add · `[` shows or hides the sidebar · `Esc` closes a task

## Privacy

| | |
|---|---|
| Where is my data? | Only in the app's storage on the device you're using (IndexedDB) |
| Can visitors to the link see my tasks? | No. Everyone gets their own empty, local copy |
| Does anything get sent online? | No. A strict Content-Security-Policy blocks all outside connections |
| What about voice input? | The 🎙️ button uses your browser's built-in speech recognition, which may send the audio to Apple or Google to turn it into text. Tideline never stores or sends it. For fully on-device voice, use the 🎤 on your keyboard instead |
| Does syncing upload anything? | No. The sync file goes straight from one device to another, however you choose to send it |
| How do I back up? | **Settings → Export backup**, then keep the file somewhere safe (Files, iCloud Drive, Google Drive…) |

Restored backups are validated and cleaned before use, and all text is shown as plain text, never run as code.

## How it's built

```
index.html            app shell
styles.css            theme: calm teal on warm paper, plus dark mode
app.js                tasks, quick-add parser, views, calendar, reminders
shared.js             date helpers + calendar file (.ics) builder
sync.js               merge logic: per-detail "latest edit wins", tombstones for deletes
sw.js                 service worker: offline cache + calendar (.ics) files
manifest.webmanifest  Home Screen name and icon
```

Run it locally: `python3 -m http.server 8000`, then open http://localhost:8000.

Run the sync tests: `node tests/sync.test.js`

## Still simmering

Like a good soup, Tideline is never quite *finished*. It gets tasted, adjusted and seasoned whenever there's time and a new idea.

The tide goes out and comes back in. So will the updates. 🌊

---

<p align="center"><sub>Made with care, for calm, focused days. 🌊</sub></p>
