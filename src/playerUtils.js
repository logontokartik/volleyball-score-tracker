// src/playerUtils.js
//
// The player database, and how a tournament's teams point into it.
//
// Two separate things live here and they are deliberately not merged:
//
//   * A **player** is a person in the club — `clubs/{clubId}/players/{id}`, one document
//     each. Players outlive tournaments, which is the whole reason they are not stored
//     inside the tournament: the same person turns up next season on a different team,
//     and a season's worth of profiles should not have to be retyped. Separate documents
//     also mean the profile can grow (jersey number, phone, availability) without every
//     scoreboard reader downloading it, and without the tournament document walking
//     toward Firestore's 1MB ceiling.
//
//   * A **roster** is which of them played for which team *in one tournament* — a small
//     list of ids on the tournament document, because that is the only place the answer
//     is even meaningful. "Which team is Priya on" has no answer without naming the
//     tournament.
//
// A roster entry also names the team's `captainId`. Captaincy sits here rather than on the
// player document because it is a property of a team in ONE tournament, not of a person:
// the same player captains on Saturday and does not next month, and two teams in the same
// draw each need their own captain. A flag on the player could not express either.
//
// Rosters are an ARRAY of `{ team, playerIds, captainId }`, not a map keyed by team name. A map
// looks tidier and is a trap: `setDoc(..., { merge: true })` merges nested maps key by
// key, so removing a team would leave its key behind forever, and team names are free
// text that can contain the '.' that Firestore reads as a field-path separator. An array
// is replaced wholesale on every write, which is exactly the semantics wanted.

/**
 * Positions offered in the dropdown. A free-typed position would be six spellings of
 * "Outside Hitter" within a season, and the field is optional anyway — the point of it
 * is grouping a roster at a glance, which only works if the values are shared.
 *
 * Stored as the display string rather than a code: nothing branches on the value, so a
 * code would only add a lookup table to keep in step.
 */
export const POSITIONS = [
  'Setter',
  'Outside Hitter',
  'Opposite',
  'Middle Blocker',
  'Libero',
  'Defensive Specialist',
  'Serving Specialist',
];

const text = (value) => String(value ?? '').trim();
const teamKey = (name) => text(name).toLowerCase();

/** Same shape the sign-in and invite code uses, so one player is one row either way. */
export const normalizePlayerEmail = (email) => text(email).toLowerCase();

/**
 * What actually gets written, from what was typed. Trimming here rather than at each
 * call site is what stops ' Priya ' and 'Priya' becoming two people.
 */
export function normalizePlayerInput(input) {
  const name = text(input?.name);
  return {
    name,
    // Lowercased for the same reason as `nameLower` below: so a later "do we already
    // know this person" lookup has something stable to match on.
    nameLower: name.toLowerCase(),
    position: POSITIONS.includes(text(input?.position)) ? text(input.position) : '',
    email: normalizePlayerEmail(input?.email),
    // Private, like the email: callers write it to playerContacts, never to players.
    phone: normalizePlayerPhone(input?.phone),
    // Public. "Manager" is printed on the roster for everyone to see, so unlike the
    // contact fields it belongs on the player document.
    isManager: input?.isManager === true,
  };
}

/**
 * Digits only, with the leading '+' kept if one was typed.
 *
 * Stored this way (E.164-ish) because the two things that consume it — `wa.me/<digits>`
 * and `sms:<digits>` reminder links — want bare digits, and because "(617) 555-0100" and
 * "617.555.0100" are the same phone and should not look like two. No country code is
 * guessed: a roster that is mostly local numbers is still dialable from a local phone,
 * and inventing a "+1" would be wrong for every player who is not.
 */
export function normalizePlayerPhone(phone) {
  const raw = text(phone);
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return raw.startsWith('+') ? `+${digits}` : digits;
}

const phoneDigitCount = (phone) => String(phone || '').replace(/\D/g, '').length;

// 7–15 digits: shorter than any real subscriber number is a typo, longer than E.164
// allows is two numbers run together. Anything between is accepted — same philosophy as
// the email check: a typo catcher, not a validator.
const looksLikePhone = (phone) => {
  const n = phoneDigitCount(phone);
  return n >= 7 && n <= 15;
};

// Deliberately loose, and the same expression the invite endpoint uses. This is a typo
// catcher, not an address validator — the field is optional, and rejecting a real but
// unusual address is worse here than accepting a wrong one.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * '' when the input is fine, otherwise the message to show. Name is the only required
 * field: a roster of names is useful on its own, and demanding an email for a fourteen
 * year old is how a roster ends up full of `a@b.com`.
 */
export function validatePlayerInput(input) {
  const p = normalizePlayerInput(input);
  if (!p.name) return 'A player needs a name.';
  if (p.name.length > 80) return 'That name is too long.';
  if (p.email && !EMAIL_RE.test(p.email)) return 'That email address does not look right.';
  if (p.phone && !looksLikePhone(p.phone)) return 'That phone number does not look right.';
  return '';
}

/**
 * Two letters for an avatar circle: first and last initials, or the first two letters of
 * a one-word name. '?' for no name, so the circle is never empty.
 *
 * profileUtils has the same idea for community profiles, but it imports from this file,
 * so importing back would make the two modules circular.
 */
export function initialsFor(name) {
  const parts = text(name).split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/**
 * "Name, email, phone" per line → `[{ name, email, phone }]`, for pasting a roster out of
 * a spreadsheet or a group chat.
 *
 * Fields after the name are recognised by SHAPE rather than by position: people paste
 * "Priya, 617-555-0100, priya@x.com" as often as the documented order, and a column
 * order rule nobody remembers would silently put phones in the email field. Something
 * with an '@' is the email; something that is only phone punctuation with 7–15 digits is
 * the phone; the first thing that is neither is the name. Commas, tabs and semicolons all
 * separate, so a copy straight out of Sheets (tab-separated) works too.
 *
 * Nothing is validated here — every row still goes through validatePlayerInput before it
 * is saved, so the preview can show which lines will fail and why instead of dropping
 * them silently.
 */
export function parseBulkPlayers(input) {
  const rows = [];
  String(input ?? '')
    .split(/\r?\n/)
    .forEach((line) => {
      const parts = line.split(/[,;\t]/).map(text).filter(Boolean);
      if (!parts.length) return;
      let name = '';
      let email = '';
      let phone = '';
      parts.forEach((part) => {
        if (!email && part.includes('@')) email = part;
        else if (!phone && /^\+?[\d\s().-]+$/.test(part) && looksLikePhone(part)) phone = part;
        else if (!name) name = part;
      });
      // A header row copied along with the data ("Name, Email, Phone") is not a player.
      if (!email && !phone && /^name$/i.test(name)) return;
      rows.push({
        name,
        email: normalizePlayerEmail(email),
        phone: normalizePlayerPhone(phone),
      });
    });
  return rows;
}

/** The ids on one team, or [] — never undefined, so callers can map straight over it. */
export function rosterPlayerIds(rosters, team) {
  const key = teamKey(team);
  const entry = (rosters || []).find((r) => teamKey(r?.team) === key);
  return (entry?.playerIds || []).map(text).filter(Boolean);
}

/**
 * One roster entry, with `captainId` present only when there actually is a captain.
 *
 * Writing `captainId: ''` on every team would put a meaningless key on every roster in
 * every tournament, and would make an "is there a captain" check depend on remembering
 * that '' is falsy. Absent means absent.
 */
function rosterEntry(team, playerIds, captainId) {
  const entry = { team, playerIds };
  const id = text(captainId);
  if (id && playerIds.includes(id)) entry.captainId = id;
  return entry;
}

/**
 * The captain's player id for one team, or '' — never undefined, and never an id that is
 * not actually on the team. A captain who has been taken off the roster is not a captain,
 * and reading it that way here means every caller does not have to remember to check.
 */
export function rosterCaptainId(rosters, team) {
  const key = teamKey(team);
  const entry = (rosters || []).find((r) => teamKey(r?.team) === key);
  const id = text(entry?.captainId);
  if (!id) return '';
  return rosterPlayerIds(rosters, team).includes(id) ? id : '';
}

/**
 * Name a team's captain, or clear it by passing the current captain's id again.
 *
 * Refuses to appoint someone who is not on the team: the alternative is a roster whose
 * captain does not appear in its own player list, which renders as no captain at all and
 * is invisible until someone wonders why the bold name went missing.
 */
export function withCaptainForTeam(rosters, team, playerId) {
  const key = teamKey(team);
  const ids = rosterPlayerIds(rosters, team);
  const id = text(playerId);
  if (id && !ids.includes(id)) return rosters || [];
  const next = id === rosterCaptainId(rosters, team) ? '' : id;
  return (rosters || []).map((r) =>
    teamKey(r?.team) === key ? rosterEntry(r.team, rosterPlayerIds(rosters, r.team), next) : r
  );
}

/**
 * A new rosters array with one team's list replaced.
 *
 * An emptied team drops out entirely rather than being stored as `playerIds: []` — the
 * two mean the same thing to every reader, and keeping the empty row would leave a
 * growing tail of teams from formats the tournament no longer uses.
 */
export function withRosterForTeam(rosters, team, playerIds) {
  const name = text(team);
  if (!name) return rosters || [];
  const key = teamKey(name);
  const ids = [];
  const seen = new Set();
  // De-duplicated because the UI can offer the same person twice — added by hand and
  // then picked again off the "already in this club" list.
  (playerIds || []).map(text).forEach((id) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  });

  const rest = (rosters || []).filter((r) => teamKey(r?.team) !== key);
  if (!ids.length) return rest;
  // Carried across rather than reset, so editing a roster does not silently unappoint the
  // captain — and dropped when that player is the one being removed.
  return [...rest, rosterEntry(name, ids, rosterCaptainId(rosters, name))];
}

/**
 * Follow the teams editor's renames and drop teams that no longer exist.
 *
 * Without this a rename silently orphans a roster — the team on the tournament is now
 * 'Storm', the roster still says 'Black', and every player on it disappears from the
 * Teams tab with nothing to explain why. The editor already tracks each row's original
 * name for exactly this reason; this is the same idea applied to the one other place
 * that stores a team name.
 *
 * @param renames Map of lowercased ORIGINAL name -> current name.
 * @param teamNames the teams that survive the save; anything else is dropped.
 */
export function remapRosters(rosters, renames, teamNames) {
  const survives = new Set((teamNames || []).map(teamKey).filter(Boolean));
  const follow = (name) => renames?.get(teamKey(name)) ?? text(name);

  const out = [];
  // Entries whose team name is UNCHANGED are processed first. That is what makes the
  // merge rule below ("the team that was already here keeps its captain") actually true:
  // processed in stored order, a renamed entry could arrive first and the winner would
  // come down to array position rather than to anything anyone decided.
  const ordered = [...(rosters || [])].sort((a, b) => {
    const aRenamed = teamKey(follow(a?.team)) !== teamKey(a?.team);
    const bRenamed = teamKey(follow(b?.team)) !== teamKey(b?.team);
    return Number(aRenamed) - Number(bRenamed);
  });

  ordered.forEach((entry) => {
    const team = follow(entry?.team);
    if (!survives.has(teamKey(team))) return;
    const ids = (entry?.playerIds || []).map(text).filter(Boolean);
    if (!ids.length) return;
    // A rename can collide with a team that already exists ('Black' -> 'Yellow'), and
    // two entries for one team is a shape nothing downstream expects. Merge instead.
    const captainId = text(entry?.captainId);
    const existing = out.find((r) => teamKey(r.team) === teamKey(team));
    if (existing) {
      ids.forEach((id) => {
        if (!existing.playerIds.includes(id)) existing.playerIds.push(id);
      });
      // Two teams merged into one cannot have two captains. The team that was already
      // here keeps its own — arbitrary, but a merge is already an unusual edit and
      // silently promoting the incoming one would be the more surprising answer.
      if (!existing.captainId && captainId && existing.playerIds.includes(captainId)) {
        existing.captainId = captainId;
      }
      return;
    }
    out.push(rosterEntry(team, [...new Set(ids)], captainId));
  });
  return out;
}

/** Every player id used by any team, for "who is unassigned" and for counting. */
export function rosteredPlayerIds(rosters) {
  const ids = new Set();
  (rosters || []).forEach((r) => (r?.playerIds || []).forEach((id) => {
    if (text(id)) ids.add(text(id));
  }));
  return ids;
}

/** Club players in the order a human reads a roster: by name, case-insensitively. */
export function sortPlayers(players) {
  return [...(players || [])].sort((a, b) =>
    text(a?.name).localeCompare(text(b?.name), undefined, { sensitivity: 'base' })
  );
}

/**
 * Resolve one team's ids against the club's players.
 *
 * An id with no player document is skipped rather than rendered as a blank row: it means
 * the player was deleted from the club while still rostered, and a nameless entry on a
 * public page is worse than a shorter list.
 */
export function rosterForTeam(rosters, team, playersById) {
  return rosterPlayerIds(rosters, team)
    .map((id) => playersById?.get?.(id))
    .filter(Boolean);
}
