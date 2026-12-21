# Club sessions: recurring scrimmages, roster, RSVP, reminders

Date: 2026-12-20 · Branch: `claude/club-sessions`

## Goal

Extend clubs beyond tournaments. A club admin creates a recurring series (e.g. "Scrimmage,
Tuesdays 7:15 PM"), the app materialises dated sessions, rostered players answer In/Out
(via a personal magic link — no account needed — or in-app when signed in), reminders go
out by email automatically and by WhatsApp/SMS through one-tap share links (hybrid — no
Twilio in v1), and scrimmages record a Light vs Dark final score.

Out of scope: iCal feed, bulletins, polls, media, payments, Twilio automation.

## Conventions (read before every task)

- CRA + React 18 + react-router v7 + Firebase v9 modular + Tailwind. Dark slate UI, amber
  accent, `min-h-[44px]` touch targets, mobile first. Match existing components.
- **Every Firestore path goes through `src/clubPaths.js`.** Add helpers there.
- Comments in this codebase explain *why*, at length where a decision is non-obvious.
  Keep that voice; do not add trivial comments.
- `firestore.rules` is the only security. Every new rule gets emulator tests in
  `firestore-tests/rules.test.mjs` (see `firestore-tests/README.md` for the run command).
- Vercel functions in `api/*.js` use the `export default { async fetch(request) }` shape.
  Admin SDK init: copy the pattern in `api/ingest-events.js` (`FIREBASE_SERVICE_ACCOUNT_JSON`,
  falls back to `service-account.local.json`). Never read/print `service-account.local.json`
  contents or `.env.local`.
- Email via Resend REST exactly like `api/send-invite.js` (RESEND_FROM derivation, escapeHtml,
  APP_BASE_URL from env, never the Host header).
- No backwards-compat shims or feature flags. Pure logic lives in plain modules with tests
  (CRA jest: `CI=true npx react-scripts test --watchAll=false <pattern>`).

## Data model

| Path | Shape | Read | Write |
|---|---|---|---|
| `clubs/{c}/series/{id}` | `{ type, title, weekdays:[0-6], startTime:'19:15', durationMin, location, timezone:'America/New_York', startDate:'2026-12-22', endDate:''|'YYYY-MM-DD', invite:'roster'|'custom', invitedPlayerIds:[], reminderHours:24, active:bool, createdAt, createdBy }` | public | club admin |
| `clubs/{c}/sessions/{id}` | `{ seriesId:''|id, occurrenceDate:'YYYY-MM-DD', type, title, startsAt:Timestamp, durationMin, location, status:'scheduled'|'cancelled', cancelReason, edited:bool, invitedPlayerIds:[], lightPlayerIds:[], darkPlayerIds:[], score:null|{light,dark}, remindedAt:null|Timestamp, createdAt }` | public | admin; scorer may change only `score`, `lightPlayerIds`, `darkPlayerIds` |
| `clubs/{c}/sessions/{id}/rsvps/{playerId}` | `{ playerId, status:'in'|'out', via:'link'|'app'|'admin', uid?, respondedAt }` | public (names are already public; counts are the point) | club admin (any player); signed-in user only for the player whose `players/{id}.uid == auth.uid`, status in/out, via 'app'. Magic-link writes go through `/api/rsvp` (Admin SDK). |
| `clubs/{c}/rsvpTokens/{token}` | `{ playerId, createdAt }` | **no client read** (server only) except club admin `list`/`get` to build share links | club admin create/delete |
| `clubs/{c}/players/{id}` | existing + `uid?` (linked account), `isManager?:bool` | public | admin only (`uid` set server-side by /api/link-player) |

Session ids for series occurrences are deterministic: `${seriesId}_${YYYYMMDD}` so
regeneration is idempotent. Session `type` ∈ `scrimmage|practice|dropin|event`.

**Account linking ("see what they played"):** done server-side by `POST /api/link-player`
(Task 5): verify the caller's ID token with the Admin SDK, require `email_verified`, find the
`playerContacts` row whose email matches, set `players/{id}.uid`. No client rule for it —
`players` stays admin-write only. Then
"My sessions" lists sessions where their rsvp is `in` or they are on light/dark, plus
tournaments whose rosters contain their playerId.

**Unknown** = invited players with no rsvp doc.

## Tasks

### Task 1 — Paths, rules, rule tests
- `clubPaths.js`: `seriesCol/seriesDoc`, `sessionsCol/sessionDoc`, `rsvpsCol/rsvpDoc`,
  `rsvpTokensCol/rsvpTokenDoc`.
- `firestore.rules`: blocks above, header comment updated, `sessionScorerFieldsOnly()`.
  rsvpTokens: no public get/list.
- Tests: public read of series/sessions/rsvps; admin writes; scorer limited to score/teams;
  outsider/other-club denied; self-rsvp only for linked player, not for another player;
  a user cannot set `uid` on a player themselves;
  rsvpTokens unreadable to public and to non-admin members.

### Task 2 — Recurrence engine (pure) + materialisation
- `src/sessionUtils.js`: `occurrencesBetween(series, fromDate, toDate)` (timezone-correct
  wall-clock → `Date`, DST-safe, no deps — use `Intl.DateTimeFormat` offset trick),
  `sessionIdFor(seriesId, date)`, `buildSessionFromSeries(series, date)`,
  `planSeriesSync(series, existingSessions, now, weeksAhead=8)` → `{ create:[], update:[], delete:[] }`:
  never touch past sessions or `edited:true` ones; delete future non-edited sessions no longer
  in the rule; update future non-edited ones whose series fields changed. `rsvpCounts(session, rsvps)`.
  `TYPE_META` (label, colour) for the four types.
- `src/sessionUtils.test.js` covering DST boundaries (Mar/Nov), endDate, multiple weekdays,
  edited/past protection.
- `api/sync-sessions.js`: cron (CRON_SECRET bearer like ingest-events) — for every club's
  active series, apply `planSeriesSync` with Admin SDK. Shared logic: put the pure module where
  both CRA and the api can import it (`api/` may import `../src/sessionUtils.js` only if it has
  no firebase/browser imports — keep it pure ESM). Add cron to `vercel.json` (daily 09:00 UTC).
- Client side: the admin "save series" path also runs `planSeriesSync` immediately in a batch so
  sessions appear without waiting for cron.

### Task 3 — Schedule + Home UI
- Nav (`ClubSectionNav`): `Live · Schedule · Roster · More`. "More" = a small page/menu at
  `/c/:slug/more` listing Completed, Archive (if sheet), Admin (if admin), My sessions. Header
  (sm+) can show all as text links.
- `/c/:slug/schedule`: Upcoming | Past segmented control; filter chips All/Games(=tournaments
  link out — omit chip if not trivial)/Practices/Scrimmages/Drop-Ins/Events; month headings;
  session cards like the screenshots (type title, date/time right, In/Out/Unknown big numbers,
  "N players"); past cards show Light/Dark + score + FINAL; cancelled = struck-through + red
  banner "This {type} has been canceled".
- `/c/:slug/s/:sessionId`: detail — counts, lists of In / Out / Unknown names, signed-in linked
  player's own In/Out buttons; admin controls: edit this date (sets `edited:true`), cancel/uncancel
  with reason, set RSVP for any player, assign Light/Dark, enter score (admin+scorer).
- Admin: "Sessions" section in AdminPage to create/edit/pause/delete a series (type, title,
  weekdays, time, duration, location, start/end date, invite whole roster or pick players,
  reminder hours) and to add a one-off session.
- Club home (`/c/:slug` Live) unchanged when a tournament is live; when there is no live
  tournament, show "Up next" session card + recent past instead of the empty state.

### Task 4 — Roster tab
- `/c/:slug/roster`: public searchable list (avatar initials, name, Manager tag, position,
  sessions played count = rsvp `in` on past non-cancelled sessions — compute client-side from
  the last ~60 days of sessions is fine).
- Admin: add player (name, position, email, phone → playerContacts), bulk paste
  ("Name, email, phone" per line), toggle manager, remove. Reuse `normalizePlayerInput` /
  `validatePlayerInput`; extend for phone (store E.164-ish digits, loose validation).
  Keep TeamsView's existing player editing working.

### Task 5 — Magic links, /api/rsvp, account linking, My sessions
- Admin generates (lazily) one `rsvpTokens` doc per player (`newConsentToken()` from waiver.js).
- `/c/:slug/r/:token` page (no sign-in): calls `GET /api/rsvp?club=&token=` → player name +
  upcoming sessions (next 4 weeks) they are invited to with current status; In/Out buttons
  `POST /api/rsvp {club, token, sessionId, status}`. Server validates token via Admin SDK,
  that the session is future, scheduled, and the player is invited; writes `via:'link'`.
  Rate-limit like send-invite.
- `POST /api/link-player {club}` with the caller's ID token (see Data model). Surface a
  "Link my account" button on Roster/My sessions for signed-in users; show a clear message
  when no roster entry matches their email.
- `/c/:slug/me` "My sessions": linked player's past sessions (played = in), upcoming with In/Out,
  tournaments rostered on.

### Task 6 — Reminders (hybrid) + score polish
- `api/session-reminders.js` hourly cron: sessions with status scheduled, `remindedAt == null`,
  `startsAt - reminderHours <= now < startsAt`. For each invited player with an email in
  playerContacts and no rsvp yet (or all? — send to all invited, copy differs if already
  answered), email their magic link (create token if missing). Then set `remindedAt`.
  Add to `vercel.json` (`0 * * * *`).
- Session detail (admin): "Remind" panel — per player row with WhatsApp (`https://wa.me/<digits>?text=`)
  and Text (`sms:<digits>?&body=`) buttons prefilled with their personal link; "Copy group
  message" (public session URL); "Email reminders now" → `POST /api/session-reminders` as admin
  (ID token, verify admin via member doc with Admin SDK) for this one session.
- Pure message builders in `src/reminderMessages.js` with tests.

## Verification
- `CI=true npx react-scripts test --watchAll=false`
- firestore-tests rules suite against emulator
- `npm run build` succeeds
