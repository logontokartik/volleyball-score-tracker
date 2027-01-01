# Sessions: spares, a players-needed cap and a waitlist

Date: 2027-01-01 · Branch: `claude/session-spares`

## Decisions (user, 2027-01-01)

- The Pick players list does **both**: search for or add people straight from it, and
  mark each picked player as a **regular** or a **spare**.
- Spares are **per series** (the same person can be a regular on Fridays and a spare on
  Tuesdays). People added from the session list join the roster marked as club spares,
  which keeps them out of "Whole roster" invites.
- Spares are pinged **manually only**: no automatic reminder. The admin gets an
  "Ask spares" panel with WhatsApp / text / email.
- **Waitlist**: each series has an optional "players needed" count. Once it is reached, a
  spare who says In goes on the waitlist. When a spot opens, the first spare on the
  waitlist moves In automatically and is emailed.

## Model

- `players/{id}.isSpare: true`: a club spare. Still on the roster page (with a "Spare"
  badge, toggled in the roster editor), but left out when "Whole roster" is resolved.
- `series` and `sessions` gain `spareIds: string[]` and `playersNeeded: number` (0 = no
  cap). Both are derived fields, so `planSeriesSync` copies edits onto future unedited
  sessions, exactly like `invitedPlayerIds`. They apply in both invite modes.
- `sessions.waitlistNotifiedIds: string[]` is written only by the server (the promotion
  email's once-only record).
- **The waitlist is computed when it is read, never stored.** It is a pure function of the
  session, the players and the RSVPs, so no write can leave it inconsistent and no rule
  has to enforce a cap:
  - `resolveInvite(session, players)` returns `{ regularIds, spareIds }`:
    - regulars in roster mode: non-spare players, minus `spareIds`;
    - regulars in custom mode: `invitedPlayerIds`;
    - spares: `spareIds` minus regulars, limited to current players.
  - `resolveInvitedIds` becomes `regularIds ∪ spareIds`. Every existing caller (RSVP
    allowed, link lookup, My sessions) keeps working, but now needs player docs (for
    `isSpare`) rather than bare ids.
  - `sessionLineup({ session, players, rsvps })` returns:
    - `inIds`: confirmed In. This is regulars who said In, plus anyone not invited whom
      an admin marked In, plus the earliest-answering spares (by `respondedAt`) up to
      `playersNeeded`. With no cap, every spare who said In counts.
    - `waitlistIds`: the remaining spares who said In, in `respondedAt` order.
    - `outIds` and `unknownIds` (unknown is regulars only).
    - `spareUnknownIds`: spares who haven't answered yet.
    - `needed`, `short`: how many more are needed.
  - Regulars are never capped. The cap only limits spares.
- `rsvpCounts` stays for the simple count. Cards, the detail page, teams and reminders
  move to `sessionLineup`.

## Tasks

1. **sessionUtils + tests.** Add `spareIds` and `playersNeeded` to `derivedFields`. Add
   `resolveInvite` and `sessionLineup`, and make `resolveInvitedIds(session, players)`
   accept player objects (or ids, in which case no one is treated as a spare). Tests
   cover:
   - spares excluded from roster mode;
   - a spare who is also a regular counts as a regular;
   - waitlist ordering, promotion when a regular goes Out, and no cap;
   - an admin-marked In for someone not invited;
   - planSeriesSync propagating spare edits.
2. **Rules + emulator tests.** `sessionOpenTo` allows `playerId in s.spareIds`. In roster
   mode the player doc must not be `isSpare`, unless the player is in `spareIds`. Tests
   cover: a spare self-RSVP on a custom session, a spare in roster mode, a club spare
   not listed being denied in roster mode, and a spare on a roster session.
3. **Series editor (`AdminSessionsEditor.js`):**
   - a "Players needed" field (optional; blank = no cap);
   - the invite list: each row is a Regular / Spare / — segmented control (custom mode).
     In "Whole roster" mode it becomes a Spares section listing the club spares plus
     anyone already in `spareIds`, as a toggle;
   - a search box on top of the list, reusing `PlayerNameSearch`. It filters the rows, and:
     - picking a public profile adds a linked player with `isSpare:true`, calls
       `/api/notify-added` and marks them as a spare on this series;
     - "Add '…' as a spare" creates a plain player with `isSpare:true`, with an optional
       email that goes to `playerContacts` and runs the same duplicate checks as
       RosterAdmin;
     - existing players are added to the list as spares;
   - validation: custom mode still needs at least one regular;
   - the same controls on the one-off session form.
4. **Roster:** a "Spare" badge on the roster page, and an "Club spare (not invited with
   the whole roster)" checkbox in RosterAdmin's edit form.
5. **Session detail + cards:**
   - lists: In, Waitlist (numbered), Out, No reply, and spares not asked yet; spares get a
     small "spare" tag;
   - the count reads "In 9 / 12" when a cap is set;
   - the teams panel uses the lineup's `inIds`, so waitlisted spares aren't put on a team;
   - SessionCard and ClubHomeSessions counts use the lineup.
6. **Player side:**
   - `/api/rsvp` lookup and answer, `RsvpLinkPage` and `MySessionsView` use the new
     resolution (the api loads the player doc);
   - after a spare answers they see "You're in", "You're #2 on the waitlist" or "Spare:
     we'll email you if a spot opens";
   - the answer response returns the lineup position.
7. **Reminders:**
   - the automatic reminder and "Email everyone now" go to regulars only;
   - `SessionRemindersPanel` gains an "Ask spares" section, shown when there are spares.
     It has a headline "N spots open" (or "Session full: spares go on the waitlist"),
     one-tap WhatsApp / text links for each spare and a shared group message, plus an
     "Email spares" button. That button calls `session-reminders` in admin mode with
     `audience:'spares'`, and the email says "A spot may be open, tap In to claim it".
8. **Promotion email.**
   - Every path that writes an RSVP (`/api/rsvp`, the app's self-RSVP, the admin's
     mark) works out the lineup as the answer lands. It sets `waitlisted: true` on an In
     from a spare that falls behind the cap, and `false` otherwise.
   - The rules allow the bool on self-RSVPs. A player who lies about it only changes
     whether they themselves get an email, so the client can be trusted with it.
   - The hourly `session-reminders` cron scans scheduled, upcoming sessions that have
     `playersNeeded > 0`. For each spare who is now in the lineup's `inIds`, whose RSVP
     has `waitlisted: true`, and who isn't yet in `waitlistNotifiedIds`:
     - it adds them to `waitlistNotifiedIds` inside a transaction first (the same claim
       pattern as `remindedAt`);
     - then it emails "A spot opened: you're in for {title} {date}", with their RSVP link
       to drop out.
   - Regulars-only reminders and the idempotency keys follow the existing pattern.

## Verification

- jest, `CI=true` build, and the rules emulator suite (see `firestore-tests/README.md`).

## Conventions for implementers

- Read `docs/plans/2026-12-20-club-sessions.md` § Conventions first (paths via `src/clubPaths.js`,
  44px touch targets, long "why" comments, admin editors on the light surface).
- Re-answering the same status must not rewrite `respondedAt` (it is the waitlist order).
- Commands (the shell's npx wrapper is broken — call node directly):
  - `N=~/.nvm/versions/node/v22.22.2/bin; CI=true $N/node node_modules/.bin/react-scripts test --watchAll=false`
  - `CI=true $N/node node_modules/.bin/react-scripts build`
  - Rules: `E=./firestore-tests/node_modules/.bin/firebase; PATH=$N:$PATH $E emulators:exec --only firestore --project demo-clubs "RULES_FILE=$PWD/firestore.rules node firestore-tests/rules.test.mjs"` (update the test count in `firestore-tests/README.md`).
- Never read `service-account.local.json` or `.env.local`.
