# Roster: add from public profiles, avoid duplicates

Date: 2026-12-21 · Branch: `claude/roster-dedupe`

## Decisions (user, 2026-12-21)

- Picking a public profile adds the player **immediately**, linked to that account, and
  emails them "You were added to {club}" with a way to leave.
- Search scope: **this club's roster + opted-in public profiles only.** Never other clubs'
  player records (no consent to cross-club discovery; rosters can include minors).
- **No email matching** against accounts (would reveal whether an email has an account).

Identity anchor is the account `uid`. Name similarity is only a hint.

## Changes

1. **Add-player name combobox** (`src/RosterAdmin.js`, new `src/PlayerNameSearch.js`):
   as the admin types (debounced, ≥2 chars), show up to three groups:
   - *Already on this roster* — players whose `nameLower` starts with / equals the query, or
     whose `uid` matches a profile result. Disabled, "already on roster".
   - *VolleyScores players* — `profiles` where `isPublic == true`, `orderBy displayNameLower`,
     `startAt(q)`, `endAt(q + '')`, `limit(8)` (index `isPublic + displayNameLower`
     already exists). Avatar/photo, city/state, positions. Choosing one adds the player.
   - *Add "{query}" as a new player* — the existing manual form, prefilled.
2. **Linked add**: `players/{id}` gets `{ name, nameLower, position (first profile position
   if valid), uid, photoURL, profileLinked: true, isManager:false }`. No `playerContacts` row
   (the club never sees the account email). Then `POST /api/notify-added {club, playerId}`.
3. **In-club duplicate warnings** for manual add and edit: same `nameLower` → confirm
   "Another player named X is already on the roster — add anyway?"; same email (admin reads
   contacts) → block with a message. Bulk paste keeps its existing name check and adds email.
4. **Bottom roster search**: when it finds no one and the viewer is admin, offer
   "Add '{query}'" which opens the add form prefilled (and the combobox suggestions).
5. **`api/notify-added.js`** (ESM, Admin SDK, pattern from `api/link-player.js` +
   `api/send-invite.js`): verify ID token; caller must be club admin (member role 'admin' or
   super admin as in `api/session-reminders.js`); read `players/{id}.uid` → `users/{uid}.email`
   (server only). Send Resend email: "{admin name} added you to {club} on VolleyScores",
   button "See your sessions" → `/c/{slug}/me`, and "Not you, or don't want to be on this
   roster? Leave it from that page." Rate limit. Mask emails in logs.
6. **Leave roster**: linked user can remove themselves. Rule on `players/{id}`: a signed-in
   user whose uid == resource.data.uid may update with affectedKeys hasOnly
   `['uid','profileLinked','leftAt']` and the result has no `uid` (unlink; the club keeps the
   historical record of sessions played). Button "Leave this roster" on My sessions with
   ConfirmDialog. Rules tests for allowed/denied cases.
7. **Reminders reach linked players without contacts**: in `api/session-reminders.js`, when an
   invited player has no `playerContacts.email` but has `uid`, use `users/{uid}.email`
   (Admin SDK). Same for admin "Email everyone now".
8. **Roster avatar** shows `photoURL` when present.

## Verification
- jest, `CI=true` build, rules emulator suite (see `firestore-tests/README.md`).
