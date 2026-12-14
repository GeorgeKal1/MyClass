<p align="center">
  <img src="apps/web/public/icon.svg" width="96" height="96" alt="myClass logo" />
</p>

<h1 align="center">myClass</h1>

<p align="center">
  A web and mobile app (PWA) for the <b>Open eClass</b> of Greek universities. Sign in with your university account, with an assistant built on <b>Google Gemini</b>
</p>

> **Unofficial.** myClass is a personal project, built by one student in their own time. It is not made, run or endorsed by any university or by GUnet (the Open eClass team), and it uses only what a signed-in student can already see on eClass.

---

## Overview

**myClass** connects to the Open eClass portals of Greek universities with each student's own account, through whatever their university uses to sign in: Apereo CAS, Shibboleth (SAML or CAS on the IdP), Keycloak, or eClass' own form. **20 universities** can sign in (see the table below); where a university has several portals (the University of Piraeus has four), they are read together and shown as one.

It puts course files, announcements, deadlines, eClass messages (read, write and reply), notes with drawings and reminders, `.zip` downloads, push notifications and an assistant that remembers and can act on eClass into one interface, built with **React + TypeScript + Tailwind CSS** and **Hono (Node.js)**.

---

## Features

### 1. Greek universities on Open eClass
- **Pick your university, sign in with your own account**: The login screen lists every university myClass can reach (search in Greek or English, accents ignored). Each one shows which account to use ("ιδρυματικός λογαριασμός", "UpnetID", …), and the choice is remembered on the device. So far only the University of Piraeus is confirmed with real student accounts; the other sign-ins are built against each university's public login pages.
- **University of Piraeus**: your department is guessed from your username (e.g. `p24xxx` → *Informatics*, `e24xxx` → *Digital Systems*) and can be changed in Settings or in Courses → All. All 11 departments' catalogs, curated semesters and study guides are supported, across all four portals.
- **Other universities**: where the username does not say the department, the sign-in page asks for it once, from your eClass' own faculty list; the catalog, enrolment and semesters follow from it. It can be changed later in Settings or in Courses → All, the same way.
- **Open eClass 3.x and 4.x**: portals on 3.16 (Ionian University, ASPETE, UTH) get their own page parsers (beta).
- **Never stuck at a screen it must not pass**: a CAPTCHA, a one-time code or a consent page at your university stops the sign-in with a clear message. myClass never answers them for you.

| Sign-in route | Universities |
| --- | --- |
| Apereo CAS | UniPi, UoA, AUEB, Panteion, UoM, UoI, UoP, UOWM, ASFA, Ionian |
| Shibboleth SAML | UPatras |
| CAS on a Shibboleth IdP | DUTH, TUC |
| Keycloak | HUA, ASPETE (CAS served by Keycloak) |
| eClass' own form | UNIWA, Aegean, AUA, UTH, University of Crete (School of Education) |
| HMU's JSON sign-in | HMU (off by default: can demand a CAPTCHA or a second factor; `MYCLASS_HMU_BETA=1` to try it) |

AUTH and NTUA refused connections from outside when last checked and are not offered.

### 2. Your courses and the full curriculum
- **Your courses first**: Opens on the courses you are subscribed to, with one-click access to the full undergraduate curriculum (`Α' Εξάμηνο` – `Η' Εξάμηνο`) at the bottom of the page.
- **Semester filter**: Filter or expand and collapse semesters (`Α_εξάμηνο` .. `Η_Εξάμηνο`) on desktop and mobile.
- **Subscribe and leave**: Subscribe (`Εγγραφή`) or leave (`Απεγγραφή`) live Open eClass courses directly from the app or via the AI Assistant, also from another department's catalog in Courses → All.
- **Forgiving search**: The catalog search ignores accents and matches numerals however they are written (`ανάλυση 1` finds `ΑΝΑΛΥΣΗ Ι`).

### 3. Academic-year filtering
- Hides stale assignments, exam slots, announcements, and project files from previous academic years while preserving timeless lecture notes and current-year projects.

### 4. Files and `.zip` downloads
- **Browse course folders**: Navigate nested document folders and download individual lecture slides, PDFs, and lab exercises.
- **Every PDF opens in the app**: PDFs are drawn by the app itself (pdf.js), so they show on every browser, also on Android (no built-in viewer), on iPhone (not only the first page) and when eClass sends a file without a PDF type. Page counter, zoom (buttons, Ctrl + wheel, pinch, double-click), selectable text, and a prompt for password-protected PDFs.
- **Back in a course**: the first Back from a folder or another tab returns to the course's files, the next one to the course list. The same with the app's Back, the browser's and the phone's back gesture.
- **Knows the file type**: a file whose title has no extension (*Personal Notes Part I*) is still recognized as a PDF, Word file or picture from eClass' address for it, its stored name or its icon, or from the file itself when it opens, and gets the preview, *Summary* and *Study* like any other.
- **Assignment files**: an assignment lists the files you handed in apart from the teacher's files. Both, and file links in its description, open in the app; if eClass answers with a page instead of the file, you get a clear message.
- **Per-course `.zip`**: Download all files of a course at once (`/api/courses/:code/documents/zip`).
- **Per-semester and all-courses `.zip`**: Download a whole semester (`Α_εξάμηνο.zip`) or every course, organized into `Εξάμηνο / Μάθημα / ...` folders.

### 5. Messages
- **Write to your course**: *New message* in Inbox → Messages picks a course, then the people eClass lets you write to there (teachers, or classmates and groups where the course allows it), with a subject, the text and eClass' own "also by email" option.
- **Reply**: an open message has a *Reply* button. The answer goes to the sender with eClass' "Re:" subject and the message quoted below it.
- **Through eClass' own forms**: messages are sent by eClass itself, so they appear there as sent by you. The compose page outside the course and `load_recipients.php` are used, so writing a message does not count as a visit to the course; only a portal without them falls back to the course's own compose page. Only you can send: the assistant and the background check never do.

### 6. Notes
- **Notes for what you study**: link a note to a course file, a deadline or a course, or keep it personal. On a computer the note and its file can sit side by side, and course files have a *Notes* button. Search, AI actions and a small chat per note.
- **Drawings**: draw with pen, highlighter and eraser. Each drawing is either *In the text* (moves with the words) or *Free* (stays where you drag it, also over the text); the last choice is remembered.
- **Formulas**: math written in LaTeX (`$x^2$` in a line, `$$...$$` on its own line) is drawn as a formula (KaTeX). Tap a formula to edit its source; it is drawn again when the caret leaves it.
- **Reminders**: set a reminder on any note (in an hour, this evening, tomorrow, Monday, or a time you pick). It arrives as a notification and opens the note; a *Reminders* filter lists the upcoming ones.

### 7. Assistant (Google Gemini)
- **Chats that stay**: keep several chats and start a new one. After its first answer a chat gets a short title of what it is about (named again once if it began with just a greeting); older chats are titled the next time the Assistant opens. Rename a chat yourself (the pencil, or press and hold on a phone) and it keeps your name. Search finds a chat by its title or by anything said in it.
- **Memory**: what you tell it about yourself (goals, how you like answers) is kept for later chats, listed under *What it remembers*, and can be forgotten one by one or all at once. It also looks through earlier chats when you mention them.
- **Learns how you write**: after a few messages it keeps a short description of how you write (Greek, English or Greeklish, how formal, how long your messages are, how long you like answers) and answers to match, still in Greek with accents unless you ask otherwise. It is updated as you write, shown under *What it remembers* and can be forgotten; after that it learns only from new messages.
- **Files as context**: attach up to 4 course files, notes or files from your device (PDF, Word, PowerPoint, Excel, text) to a chat; it reads them for every question in that chat.
- **Writes notes for you**: "remind me tomorrow at 9 to study" becomes a personal or deadline note with a reminder, shown in the chat with a link to it.
- **Knows your courses**: Answers questions about your current assignments/projects, announcements, professors, uploaded files, and semester subjects.
- **Asks before acting**: Can subscribe you to a course, unenroll you when a semester ends, or archive completed semesters. It always shows a confirmation card (`[Confirm] [Cancel]`) before changing anything on eClass.
- **Joins the course you mean**: Say it the way you would ("γράψε με στην Ανάλυση 1", "ανάλυση ένα", "Analysis I", `ΤΜΑ117` typed on a Greek keyboard). The server looks the course up in the catalog before any card is shown, ignoring accents and reading `1` / `ένα` / `Ι` as the same numeral; a course code is also looked up in the department it belongs to. If several courses fit, the assistant lists them and asks; if a course is already joined, closed, or needs the teacher's registration code, it says so instead of showing a card that would fail.
- **Shows its work**: While it answers, the assistant lists each step as it goes ("Searching the catalog → 3 results", "Finding the course → ΑΝΑΛΥΣΗ Ι"), and its face reacts: it listens while you type, thinks while it works and smiles when it answers.
- **Works without setup**: Uses the server's shared Gemini key (`GEMINI_API_KEY`, cheapest available Flash / Flash-Lite model picked automatically), limited to 15 requests per student per hour (`AI_HOURLY_LIMIT`). Students who add their own **Google AI Studio API key** (encrypted at rest) have no limit.
- **Summaries and study material**: Summarizes a lecture file, or turns it into flashcards, a quiz or exam-style questions with model answers. Password-locked PDFs get a clear message instead of an error.
- **Math as formulas**: every answer, summary, study set and note the AI writes puts math in LaTeX, and the app draws it as formulas instead of plain text.
- **Announcement triage**: Sorts announcements into *Action needed* and *FYI*.

### 8. Mobile and push notifications (PWA)
- **Swipe navigation**: Swipe left and right on mobile to move between pages (`Home` ↔ `Courses` ↔ `Inbox` ↔ `Assistant` ↔ `Notes` ↔ `My stats` ↔ `Settings`). The phone's bottom bar ends with Notes; the menu button next to the bell opens My stats and Settings.
- **Press and hold**: on a phone, press and hold a note (Open, Pin, Remove reminder, Delete) or a chat (Open, Rename, Delete) for its options.
- **A sidebar that folds**: on a computer, hover the logo and click it to fold the sidebar to a strip of icons (and again to unfold it); the choice is kept per device.
- **Installable (PWA)**: Add `myClass` to your phone's home screen on **Android** or **iOS (Safari 16.4+)** to run it full screen.
- **Live updates and Web Push (VAPID)**: Background polling picks up new announcements, messages and deadlines and sends them through **Server-Sent Events (SSE)** and **Web Push** (`/sw.js`). Deadline reminders go out 24 hours and 1 hour before each deadline, and note reminders at the time you set.
- **One inbox**: Notifications and course announcements share one list, with *Announcements* and *Action needed* filters.
- **Read means read**: Opening a message marks it read straight away, clears its notification, and keeps it read even when eClass still lists it as new.
- **Calendar feed and widget**: Subscribe to your deadlines as a calendar feed (Google Calendar, Apple Calendar), or add the deadlines widget on Windows 11.

### 9. Languages, themes and accessibility
- **Bilingual**: Instant switch between **Greek (`ΕΛ`)** and **English (`EN`)**.
- **Light and dark themes**: Follows the device, or pick one in Settings.
- **Two styles**: *Balance* (the default) has black and grey surfaces, pill-shaped buttons, rounder cards and soft lavender touches on buttons, icons, hovers and charts (and, in the light theme, in the page, lines and text). *Classic* is the original lavender look. Switch in Settings › Appearance › Style; the choice is kept on each device.
- **Motion**: Course icons drift behind the sign-in screen and empty lists, nav icons make a small move when their tab opens, and the Inbox bell rings when something new arrives.
- **Accessibility**: Four text sizes and a Reduce motion switch (off by default) that stops every animation.

---

## Security and privacy

- **AES-256-GCM encryption at rest**: When *"Remember me"* is enabled for background notifications, university credentials, serialized Open eClass cookie jars, and user-supplied Gemini API keys are encrypted using **AES-256-GCM** with random 96-bit IVs and 128-bit authentication tags (`apps/server/src/crypto.ts`).
- **HttpOnly session cookies**: Browser sessions use random 192-bit session IDs stored in `HttpOnly`, `SameSite=Lax` cookies.
- **Rate limiting and security headers**: Login rate limiting and strict API response headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`).
- **Delete your data**: Users can permanently delete all local session data, encrypted credentials, and settings at any time from **Settings → Delete my data**.
- **Nothing sensitive in git**: `.gitignore` excludes `.env*`, `.data/`, and live session artifacts so sensitive data is never committed.

---

## Project structure

```text
myClass/
├── apps/
│   ├── server/                 # Hono + TypeScript backend API (port 8787)
│   │   └── src/
│   │       ├── eclass/
│   │       │   ├── connector.ts          # Live Open eClass client (courses, files, catalog, stats)
│   │       │   ├── course-match.ts       # Finds the course a typed name or code means
│   │       │   ├── sso.ts                # Sign-in: CAS, Shibboleth, Keycloak, native, HMU (beta)
│   │       │   ├── parsers.ts            # HTML/AJAX/RSS/CSRF parsers for Open eClass 4.x
│   │       │   ├── parsers-3x.ts         # The same for Open eClass 3.x, picked by release
│   │       │   ├── profiles/             # Per-university behaviour (UniPi's own, generic for the rest)
│   │       │   ├── unipi-curriculum.ts   # Semester mapping (Α'–Η') & academic-year filters
│   │       │   └── universities.ts       # Registry of universities and their portals
│   │       ├── ai.ts                     # Gemini AI assistant & tool calling
│   │       ├── chat.ts                   # Assistant chats, attached files and memory
│   │       ├── notes.ts                  # Notes the assistant writes, note reminders
│   │       ├── crypto.ts                 # AES-256-GCM encryption utilities
│   │       ├── poller.ts                 # Background notification poller & Web Push (VAPID)
│   │       ├── read-state.ts             # Messages opened in myClass stay read
│   │       ├── store.ts                  # Encrypted local persistence layer
│   │       └── index.ts                  # HTTP/SSE API routes
│   └── web/                    # React 19 + Vite + Tailwind CSS v4 frontend (port 5173)
│       ├── public/
│       │   ├── icon.svg                  # myClass vector icon
│       │   ├── icon-192.png              # 192x192 PWA & Web Push notification icon
│       │   ├── icon-512.png              # 512x512 PWA maskable icon
│       │   ├── apple-touch-icon.png      # 180x180 iOS Home Screen icon
│       │   ├── manifest.webmanifest      # Web App Manifest (standalone PWA)
│       │   └── sw.js                     # Service Worker for Web Push notifications
│       └── src/
│           ├── App.tsx                   # Desktop & mobile swipe UI views
│           ├── assistant.tsx             # The assistant: chats, memory, attached files
│           ├── compose.tsx               # Writing and replying to eClass messages
│           ├── notes.tsx                 # Notes, their links and reminders
│           ├── press.tsx                 # Press and hold, and the phone's option sheet
│           ├── richtext.tsx              # AI text: lists, bold and LaTeX formulas (KaTeX)
│           ├── sketch.tsx                # Drawings in notes (in the text or free)
│           ├── docviewer.tsx             # Course file viewer, summaries and study cards
│           ├── pdfview.tsx               # PDF viewer (pdf.js)
│           ├── api.ts                    # Typed API client & Web Push registration
│           ├── i18n.ts                   # Greek (el) & English (en) dictionary
│           ├── motion.tsx                # Drifting icons, nav icon moves, the assistant's face
│           ├── university.tsx            # Sign-in page: university picker and department step
│           ├── look.ts                   # The Balance / Classic style switch
│           ├── look-balance.css          # The Balance style (only under html.look-balance)
│           └── index.css                 # Light/dark theme tokens & animations
└── packages/
    └── shared/                 # Shared TypeScript types & Zod schemas (@myclass/shared)
```

---

## Getting started

### Prerequisites
- **Node.js** `>= 20.x`
- **npm** `>= 10.x`

### 1. Install dependencies
```bash
npm install
```

### 2. Environment (optional)
Copy `apps/server/.env.example` to `apps/server/.env` if you want to pin custom keys. In development, `ENCRYPTION_KEY` and the VAPID keys are generated automatically in `apps/server/.data/` when they are not set:

```env
PORT=8787
WEB_ORIGIN=http://localhost:5173

# 32-byte key, base64-encoded, for AES-256-GCM credential encryption
# (generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
ENCRYPTION_KEY=

# Shared Gemini key so the assistant works for everyone without setup
# (students can still add their own key in Settings). https://aistudio.google.com/app/apikey
GEMINI_API_KEY=
# Optional: force a model; empty = best available Flash / Flash-Lite
GEMINI_MODEL=
# Requests per hour for students on the shared key (0 = no limit)
AI_HOURLY_LIMIT=15
```

### 3. Run in development
```bash
npm run dev
```
- **Web app**: [http://localhost:5173](http://localhost:5173)
- **API server**: [http://localhost:8787](http://localhost:8787)

### 4. Typecheck, test and build
```bash
npm run typecheck
npm test
npm run build
```

### 5. Check the university registry
```bash
npm run probe:universities
```
For every portal in `apps/server/src/eclass/universities.ts` it reads only public pages (`midentity.php`, `login_form.php` and the first SSO hop), never signs in and never opens a course page. It prints each portal's Open eClass release, sign-in route, mobile-API state, TLS result and SSO host, whether the sign-in form matches myClass' adapter, and any drift from the registry. Run it before releases.

### 6. Deploying to production
`npm run build` builds the web app; `npm start` then serves both the API and the built web app from one Node process on `PORT`.

Set these environment variables on the host (the server prints a warning at startup for each one that is missing when `NODE_ENV=production`):

| Variable | Why it matters |
| --- | --- |
| `NODE_ENV=production` | Enables production defaults (Secure session cookies, `WEB_ORIGIN` defaults to `PUBLIC_URL`). |
| `PUBLIC_URL` | The public `https://` address of the app. Used for the Google OAuth redirect and as the web origin. |
| `DATA_DIR` | Folder for `db.json` (users, sessions, encrypted credentials). Point it at a **persistent disk/volume** — on hosts with an ephemeral filesystem everything is lost on each redeploy otherwise. |
| `ENCRYPTION_KEY` | Keeps the encryption key out of `DATA_DIR`, so a copy of the data alone cannot be decrypted. Must stay the same across deploys or stored credentials become unreadable. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Keep Web Push subscriptions valid across deploys (`npx web-push generate-vapid-keys`). |
| `GEMINI_API_KEY` | The shared key behind the assistant, summaries and study material. `.env` is not deployed, so set it on the host too; without it AI only works for students who add their own key. The server logs `[ai] shared Gemini key OK` at startup when it works. |

---

## Push notifications on mobile

1. Open `myClass` on your phone browser (**Chrome** on Android or **Safari** on iOS 16.4+).
2. Add it to your home screen:
   - **iOS (Safari)**: Open the menu next to the address bar (iOS 27: **Page Menu** on its left, iOS 26: **More** `•••`, older: skip this), tap **Share** (`Κοινή χρήση`) → **Add to Home Screen** (`Προσθήκη στην οθόνη Αφετηρίας`), leave **Open as Web App** on and tap **Add**. The app shows these steps for your version under **Show me how** (`Δες τα βήματα`). It cannot be done from inside another app's browser (Instagram, Messenger…).
   - **Android (Chrome)**: Tap the menu (`⋮`) → **Add to Home screen / Install app**.
3. Open `myClass` from your home screen, go to **Settings → Notifications**, and tap **Turn on** (`Ενεργοποίηση`).

---

## License

MIT. This is an unofficial, personal, non-commercial project. It is not made or endorsed by any university or by GUnet.
