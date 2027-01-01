// Recurrence engine for club sessions (scrimmages, practices, drop-ins, events).
//
// This module is deliberately pure ESM with no imports at all: it is shared between the
// CRA bundle (admin "save series" path) and `api/sync-sessions.js` on Vercel's Node
// runtime, which imports it by relative path. A firebase or browser import here would
// break one side or the other. Times are plain JS `Date`s in this layer; callers convert
// to/from Firestore Timestamps (client SDK or Admin SDK — they are different classes).
// Existing sessions passed in may carry either kind of Timestamp: anything with a
// `toDate()` is accepted.

export const SESSION_TYPES = ['scrimmage', 'practice', 'dropin', 'event'];

// `accent` is a Tailwind colour family, not a class. Tailwind only ships classes it can
// find as literal strings in the source, so UI code must map these to full class names
// (e.g. a lookup of 'sky' -> 'bg-sky-500/15 text-sky-300') rather than building
// `bg-${accent}-500` at runtime, or the classes will be purged from the build.
export const TYPE_META = {
  scrimmage: { label: 'Scrimmage', plural: 'Scrimmages', accent: 'sky' },
  practice: { label: 'Practice', plural: 'Practices', accent: 'emerald' },
  dropin: { label: 'Drop-In', plural: 'Drop-Ins', accent: 'violet' },
  event: { label: 'Event', plural: 'Events', accent: 'rose' },
};

// The zone every club so far plays in, and the editors' default. Used whenever a series or
// session has no `timezone`: falling back to the HOST's zone instead would make the same
// series produce different instants in a browser and on Vercel (which runs in UTC).
export const DEFAULT_TIMEZONE = 'America/New_York';

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{1,2}):(\d{2})$/;

function parseDateStr(dateStr) {
  const m = DATE_RE.exec(String(dateStr || ''));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

// Calendar-date arithmetic is done on UTC midnights so that neither the host's local
// zone nor DST can shift a date by a day. These numbers never represent real instants.
function dateStrToUtcMs(dateStr) {
  const p = parseDateStr(dateStr);
  return p ? Date.UTC(p.y, p.m - 1, p.d) : NaN;
}

function utcMsToDateStr(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(dateStr, days) {
  return utcMsToDateStr(dateStrToUtcMs(dateStr) + days * DAY_MS);
}

/** 0=Sun..6=Sat for a 'YYYY-MM-DD' calendar date, independent of any time zone. */
export function weekdayOf(dateStr) {
  return new Date(dateStrToUtcMs(dateStr)).getUTCDay();
}

const partsFormatters = new Map();
function partsFormatter(timeZone) {
  let f = partsFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatters.set(timeZone, f);
  }
  return f;
}

function zonedParts(date, timeZone) {
  const out = {};
  for (const { type, value } of partsFormatter(timeZone || DEFAULT_TIMEZONE).formatToParts(date)) {
    if (type !== 'literal') out[type] = Number(value);
  }
  // Some engines still render midnight as 24 even with h23.
  if (out.hour === 24) out.hour = 0;
  return out;
}

/** Offset (ms) of `timeZone` from UTC at instant `date`; e.g. -4h for EDT. */
function zoneOffsetMs(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** 'YYYY-MM-DD' of instant `date` as seen on a wall calendar in `timeZone`. */
export function dateStrInZone(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * The instant at which clocks in `timeZone` read `dateStr timeStr`.
 *
 * No tz library: treat the wall time as if it were UTC, subtract the zone's offset at that
 * guess, then re-measure the offset at the result. The second pass matters on DST change
 * days, where the offset at the naive guess (hours away from the real instant) can be the
 * pre-change one. For a wall time inside the spring-forward gap (02:30 that never happens)
 * this lands an hour later, which is the conventional answer and irrelevant for evening
 * sessions anyway.
 */
export function zonedWallTimeToDate(dateStr, timeStr, timeZone) {
  const d = parseDateStr(dateStr);
  const t = TIME_RE.exec(String(timeStr || ''));
  if (!d || !t) return null;
  const guess = Date.UTC(d.y, d.m - 1, d.d, Number(t[1]), Number(t[2]));
  let result = guess - zoneOffsetMs(new Date(guess), timeZone);
  const corrected = guess - zoneOffsetMs(new Date(result), timeZone);
  if (corrected !== result) result = corrected;
  return new Date(result);
}

function seriesWeekdays(series) {
  return new Set((series.weekdays || []).map(Number));
}

/** Whether the series rule produces an occurrence on `dateStr` (ignoring any window). */
export function isOccurrence(series, dateStr) {
  if (!parseDateStr(dateStr)) return false;
  if (series.startDate && dateStr < series.startDate) return false;
  if (series.endDate && dateStr > series.endDate) return false;
  return seriesWeekdays(series).has(weekdayOf(dateStr));
}

/**
 * Occurrence dates ('YYYY-MM-DD') of the series between two dates, both inclusive, clipped
 * to the series' own startDate/endDate (also inclusive). Plain string comparison is safe
 * because the format is fixed-width.
 */
export function occurrencesBetween(series, fromDateStr, toDateStr) {
  let from = fromDateStr;
  let to = toDateStr;
  if (series.startDate && series.startDate > from) from = series.startDate;
  if (series.endDate && series.endDate < to) to = series.endDate;
  if (!parseDateStr(from) || !parseDateStr(to) || from > to) return [];
  const days = seriesWeekdays(series);
  if (!days.size) return [];
  const out = [];
  for (let ms = dateStrToUtcMs(from), end = dateStrToUtcMs(to); ms <= end; ms += DAY_MS) {
    if (days.has(new Date(ms).getUTCDay())) out.push(utcMsToDateStr(ms));
  }
  return out;
}

/** Deterministic id so regenerating a series is idempotent: `${seriesId}_YYYYMMDD`. */
export function sessionIdFor(seriesId, dateStr) {
  return `${seriesId}_${String(dateStr).replace(/-/g, '')}`;
}

/**
 * The session document for one occurrence of a series, minus `createdAt` (the caller
 * stamps it with its own SDK's server timestamp).
 *
 * Invitations: the session copies `invite` from the series. For 'custom' it also copies the
 * picked `invitedPlayerIds`; for 'roster' it stores an empty list and the invitee set is
 * resolved at read time against the club's current players (`resolveInvitedIds`). That way
 * a player added to the roster mid-season is automatically invited to every upcoming
 * session without rewriting them, and a removed player drops off.
 *
 * Spares (`spareIds`) and the cap (`playersNeeded`) are copied in BOTH invite modes: a
 * roster-mode series can still list a few outsiders as spares, and a spare listed on the
 * series must not be pulled into "Whole roster" just because they are also on the roster.
 *
 * `reminderHours` is copied too so the reminder cron can work from the session alone,
 * and so one-off sessions (no series) can carry their own. `timezone` likewise: reminders,
 * share messages and "edit this date" all need the zone the start time was set in, and a
 * one-off or a deleted series' leftovers have no series to ask.
 */
export function buildSessionFromSeries(series, seriesId, dateStr) {
  return {
    seriesId,
    occurrenceDate: dateStr,
    status: 'scheduled',
    cancelReason: '',
    edited: false,
    lightPlayerIds: [],
    darkPlayerIds: [],
    score: null,
    remindedAt: null,
    ...derivedFields(series, dateStr),
  };
}

// The fields a session inherits from its series and that `planSeriesSync` keeps in step.
// Everything else on a session (status, teams, score, remindedAt) belongs to the session.
function derivedFields(series, dateStr) {
  const invite = series.invite === 'custom' ? 'custom' : 'roster';
  const timezone = series.timezone || DEFAULT_TIMEZONE;
  return {
    type: series.type,
    title: series.title || TYPE_META[series.type]?.label || '',
    startsAt: zonedWallTimeToDate(dateStr, series.startTime, timezone),
    timezone,
    durationMin: Number(series.durationMin) || 0,
    location: series.location || '',
    invite,
    invitedPlayerIds: invite === 'custom' ? [...(series.invitedPlayerIds || [])] : [],
    spareIds: uniqueIds(series.spareIds),
    playersNeeded: normalisePlayersNeeded(series.playersNeeded),
    reminderHours: Number(series.reminderHours) || 0,
  };
}

// Deduped, order kept, falsy entries dropped. Order matters only for display (the editor
// lists spares in the order they were added), but it also keeps `sameValue`'s ordered
// array comparison stable: the same series always derives the same array.
function uniqueIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))];
}

// A non-negative whole number; 0 means "no cap". Blank, negative or junk input from the
// editor all collapse to 0 rather than to a cap nobody meant to set.
function normalisePlayersNeeded(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Callers pass either player docs (`{ id, isSpare }`) or, in the older call sites, bare id
// strings. A bare id carries no `isSpare`, so nobody given that way is a club spare.
function normalisePlayers(players) {
  return (players || [])
    .map((p) => (typeof p === 'string' ? { id: p, isSpare: false } : p))
    .filter((p) => p && p.id);
}

/**
 * Who is invited to a session, split into regulars and spares: `{ regularIds, spareIds }`.
 *
 * Regulars:
 * - 'roster' sessions: the club's current players, minus club spares (`isSpare: true`),
 *   minus anyone listed in this session's `spareIds`. Club spares stay on the roster page
 *   but must not be swept into "Whole roster"; a series can still ask one as a spare by
 *   listing them in `spareIds`.
 * - anything else ('custom', or sessions with no `invite` field — one-offs created before
 *   it existed, or by hand): the stored `invitedPlayerIds`.
 *
 * Spares: `spareIds` minus the regulars. Someone who is both picked and listed as a spare
 * is a regular — the stronger invitation wins, so they are never capped or waitlisted.
 *
 * Spares are deliberately NOT filtered against `players`. `invitedPlayerIds` never has
 * been either: a player deleted from the roster after being picked simply has no name to
 * show, and callers that render names already drop unknown ids. Filtering here would also
 * make the result depend on whether the caller passed the whole roster or a single player
 * (MySessionsView and /api/rsvp pass just the one player), which is exactly the kind of
 * divergence that lets the app and the api disagree about who is invited.
 */
export function resolveInvite(session, players) {
  const listedSpares = uniqueIds(session?.spareIds);
  let regularIds;
  if (session?.invite === 'roster') {
    const spareSet = new Set(listedSpares);
    regularIds = uniqueIds(
      normalisePlayers(players)
        .filter((p) => !p.isSpare && !spareSet.has(p.id))
        .map((p) => p.id)
    );
  } else {
    regularIds = uniqueIds(session?.invitedPlayerIds);
  }
  const regularSet = new Set(regularIds);
  return { regularIds, spareIds: listedSpares.filter((id) => !regularSet.has(id)) };
}

/**
 * Everyone invited to a session, regulars then spares (see `resolveInvite`). Spares are
 * invited too: they may RSVP, they just aren't reminded and may end up on the waitlist.
 *
 * `players` may be player docs or bare ids. With bare ids nobody is a club spare, so a
 * roster session still invites every id given, plus any listed spares — the same answer
 * as before spares existed, for every session that has no `spareIds`.
 */
export function resolveInvitedIds(session, players) {
  const { regularIds, spareIds } = resolveInvite(session, players);
  return [...regularIds, ...spareIds];
}

export function toDate(value) {
  if (value == null) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') return value.toDate();
  return new Date(value);
}

function sameValue(a, b) {
  if (a instanceof Date || b instanceof Date) {
    const da = toDate(a);
    const db = toDate(b);
    return !!da && !!db && da.getTime() === db.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return (a ?? null) === (b ?? null);
}

/**
 * What to write so that a series' materialised sessions match its rule.
 *
 * `existingSessions` is `[{ id, ...data }]`; sessions of other series are ignored, so the
 * caller may pass a whole club's sessions. Returns plain-Date payloads:
 * `{ create: [{id, data}], update: [{id, data}], delete: [id] }`, where update data is a
 * partial containing only the derived fields that changed.
 *
 * Invariants, in order of precedence:
 * - A session that has started (startsAt <= now) is history: never touched, never
 *   recreated. Changing a series must not rewrite who played last Tuesday.
 * - A session an admin edited by hand (`edited: true`) is theirs: never touched, and its id
 *   is never reused for a fresh create.
 * - Paused series (`active === false`) take down every remaining future session.
 * - Future sessions the rule no longer produces are deleted. One beyond the window that
 *   the rule still produces (e.g. weeksAhead was lowered) is kept and kept in sync rather
 *   than deleted, since it would only be recreated later with its RSVPs gone.
 * - Missing occurrences from today (in the series' zone) to today + weeksAhead weeks are
 *   created, except ones whose start time has already passed today.
 *
 * Deleting a session doc does not delete its `rsvps` subcollection, and ids are
 * deterministic, so a date recreated later would resurrect stale answers. Every caller
 * that applies `plan.delete` must therefore delete each session's rsvps too
 * (AdminSessionsEditor's deleteRsvpsOf, sync-sessions' recursiveDelete).
 */
export function planSeriesSync({ series, seriesId, existingSessions = [], now, weeksAhead = 8 }) {
  const plan = { create: [], update: [], delete: [] };
  const nowMs = now.getTime();
  const mine = existingSessions.filter((s) => s.seriesId === seriesId);
  const existingById = new Map(mine.map((s) => [s.id, s]));
  const isFuture = (s) => {
    const start = toDate(s.startsAt);
    return !!start && start.getTime() > nowMs;
  };

  const today = dateStrInZone(now, series.timezone || DEFAULT_TIMEZONE);
  const windowEnd = addDays(today, weeksAhead * 7);
  const wanted =
    series.active === false ? [] : occurrencesBetween(series, today, windowEnd);
  const wantedIds = new Set(wanted.map((d) => sessionIdFor(seriesId, d)));

  for (const s of mine) {
    if (!isFuture(s) || s.edited) continue;
    const date = s.occurrenceDate;
    const stillProduced =
      series.active !== false &&
      (wantedIds.has(s.id) || (date > windowEnd && isOccurrence(series, date)));
    if (!stillProduced) {
      plan.delete.push(s.id);
      continue;
    }
    const derived = derivedFields(series, date);
    const changes = {};
    for (const [key, value] of Object.entries(derived)) {
      if (!sameValue(s[key], value)) changes[key] = value;
    }
    // A session whose new time is already past is left alone rather than moved into
    // history; the next run will treat it as past.
    if (changes.startsAt && changes.startsAt.getTime() <= nowMs) continue;
    if (Object.keys(changes).length) plan.update.push({ id: s.id, data: changes });
  }

  for (const date of wanted) {
    const id = sessionIdFor(seriesId, date);
    if (existingById.has(id)) continue;
    const data = buildSessionFromSeries(series, seriesId, date);
    if (!data.startsAt || data.startsAt.getTime() <= nowMs) continue;
    plan.create.push({ id, data });
  }

  return plan;
}

/**
 * In / Out / Unknown for a session. In and Out count every RSVP, including players who
 * were not invited (an admin can mark anyone, and a player dropped from a custom list
 * after answering still answered); Unknown is invited players with no RSVP at all.
 */
export function rsvpCounts({ invitedIds = [], rsvps = [] }) {
  const statusById = new Map();
  for (const r of rsvps) {
    if (r?.playerId) statusById.set(r.playerId, r.status);
  }
  const inIds = [];
  const outIds = [];
  for (const [playerId, status] of statusById) {
    if (status === 'in') inIds.push(playerId);
    else if (status === 'out') outIds.push(playerId);
  }
  const unknownIds = [...new Set(invitedIds)].filter((id) => !statusById.has(id));
  return {
    in: inIds.length,
    out: outIds.length,
    unknown: unknownIds.length,
    inIds,
    outIds,
    unknownIds,
  };
}

// Sort key for the waitlist. `respondedAt` may be a Firestore Timestamp (either SDK), a
// Date or epoch ms. A missing one (a serverTimestamp still pending in a local snapshot, or
// an RSVP written before the field existed) sorts last: we cannot prove it came first.
function respondedMs(rsvp) {
  const d = toDate(rsvp?.respondedAt);
  const ms = d ? d.getTime() : NaN;
  return Number.isFinite(ms) ? ms : Infinity;
}

/**
 * Who is actually playing, worked out from the session, the club's players and the RSVPs.
 * The waitlist is never stored: it is a pure function of these three, so no write can
 * leave it inconsistent and no security rule has to police a cap.
 *
 * - `inIds`: confirmed In. Regulars who said In, plus anyone not invited at all whom an
 *   admin marked In (`via: 'admin'` — they are playing; the admin said so), plus the
 *   earliest-answering spares by `respondedAt` (ties by playerId, so every reader agrees)
 *   up to whatever room `playersNeeded` leaves after the non-spares. With no cap every
 *   spare In counts. Regulars and admin-marked players are never capped, even past
 *   `playersNeeded`: the cap exists to stop spares crowding out regulars, not to turn
 *   regulars away.
 *
 *   Any OTHER In from someone who is neither a regular nor a spare is ignored: it was
 *   given while they were invited and they no longer are — a spare taken off `spareIds`,
 *   a roster player newly ticked as a club spare. Counting it as an uncapped In would
 *   let a stale answer crowd real spares onto the waitlist, with nobody on screen to
 *   explain why. Such an In is listed nowhere (not in, not waitlisted).
 *
 *   "Neither" has to be decidable by callers that pass only the answering player's own
 *   doc (MySessionsView, /api/rsvp). In custom mode it is: the session alone says who is
 *   picked. In roster mode it takes the player's doc (`isSpare`), so an id absent from
 *   `players` is given the benefit of the doubt and counted as a regular, exactly as
 *   before; only a player passed in and shown not to be invited is dropped. Callers that
 *   hold the whole roster (the session page, cards, the cron) therefore drop every stale
 *   In from someone still on it, and single-player callers still count every other
 *   regular's In toward the cap. (A player deleted from the roster after answering In
 *   still counts, as rosterLineup notes: their answer is a record of the session.)
 * - `waitlistIds`: the remaining spares who said In, in `respondedAt` order. When a
 *   regular goes Out, the room reappears and the first of these moves into `inIds` on the
 *   next read — that is the whole "promotion" mechanism.
 * - `outIds`: every Out, invited or not (matching `rsvpCounts`).
 * - `unknownIds`: regulars with no RSVP. `spareUnknownIds`: spares with no RSVP, listed
 *   separately because nobody chases spares automatically.
 * - `needed`: the cap (0 = none); `short`: how many more Ins the cap still wants.
 *
 * RSVPs are keyed by playerId; if the same player appears twice the last one wins, as in
 * `rsvpCounts`.
 */
export function sessionLineup({ session, players = [], rsvps = [] }) {
  const { regularIds, spareIds } = resolveInvite(session, players);
  const spareSet = new Set(spareIds);
  const needed = normalisePlayersNeeded(session?.playersNeeded);

  const rsvpById = new Map();
  for (const r of rsvps) {
    if (r?.playerId) rsvpById.set(r.playerId, r);
  }

  const regularSet = new Set(regularIds);
  const passedIds = new Set(normalisePlayers(players).map((p) => p.id));
  const rosterMode = session?.invite === 'roster';
  // See the note above: regular, admin-marked, or (roster mode) a player we were not
  // shown and so cannot prove uninvited.
  const countsAsIn = (playerId, r) =>
    regularSet.has(playerId) || r.via === 'admin' || (rosterMode && !passedIds.has(playerId));

  const nonSpareIn = [];
  const spareIn = [];
  const outIds = [];
  for (const [playerId, r] of rsvpById) {
    if (r.status === 'in') {
      if (spareSet.has(playerId)) spareIn.push(r);
      else if (countsAsIn(playerId, r)) nonSpareIn.push(r);
    } else if (r.status === 'out') outIds.push(playerId);
  }
  spareIn.sort(
    (a, b) => respondedMs(a) - respondedMs(b) || (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0)
  );
  // With no cap there is room for every spare who said In.
  const room = needed ? Math.max(0, needed - nonSpareIn.length) : spareIn.length;
  const inIds = [...nonSpareIn.map((r) => r.playerId), ...spareIn.slice(0, room).map((r) => r.playerId)];
  const waitlistIds = spareIn.slice(room).map((r) => r.playerId);

  return {
    inIds,
    waitlistIds,
    outIds,
    unknownIds: regularIds.filter((id) => !rsvpById.has(id)),
    spareUnknownIds: spareIds.filter((id) => !rsvpById.has(id)),
    regularIds,
    spareIds,
    needed,
    short: needed ? Math.max(0, needed - inIds.length) : 0,
  };
}

/**
 * Spares the hourly cron must put (back) on the waitlist: everyone in the lineup's
 * `waitlistIds` whose RSVP is not stamped `waitlisted: true`, or who is already in the
 * session's `waitlistNotifiedIds`.
 *
 * A spare confirmed In can lose their place without touching their own answer: a regular
 * saying In later (regulars are uncapped), or the cap being lowered. Their RSVP still says
 * `waitlisted: false` from when they answered, and they may be on `waitlistNotifiedIds`
 * from an earlier promotion — either would stop the promotion email when the lineup puts
 * them back In. Re-stamping `waitlisted: true` and clearing the notified record makes the
 * next promotion look exactly like a first one.
 */
export function waitlistResets({ session, players = [], rsvps = [] }) {
  const { waitlistIds } = sessionLineup({ session, players, rsvps });
  const notified = new Set(Array.isArray(session?.waitlistNotifiedIds) ? session.waitlistNotifiedIds : []);
  const rsvpById = new Map(rsvps.filter((r) => r?.playerId).map((r) => [r.playerId, r]));
  return waitlistIds.filter((id) => rsvpById.get(id)?.waitlisted !== true || notified.has(id));
}

/**
 * The `respondedAt` to write for an answer, given the player's `previous` RSVP (or null).
 *
 * `respondedAt` is the waitlist order, so re-answering the SAME status must keep the old
 * value: a spare tapping In twice (or a link page retrying a request) must not lose their
 * place. Any change of status is a new answer and gets `fresh` (the caller's own SDK's
 * serverTimestamp(), or a Date in tests). A previous value that is missing or null — an
 * RSVP from before the field existed, or a pending serverTimestamp seen in a local
 * snapshot — cannot be preserved, so it also gets `fresh`.
 */
export function answerRespondedAt(previous, status, fresh) {
  return previous && previous.status === status && previous.respondedAt != null ? previous.respondedAt : fresh;
}

/**
 * The lineup as it would be once `playerId` answers `status` ('in' | 'out', or null for
 * "cleared"), landing at `now`. Every write path uses this to decide `waitlisted` before it
 * writes, and the player-facing pages use it to show where an answer put the player
 * without waiting for the write to round-trip. `respondedAt` follows answerRespondedAt.
 */
export function lineupWithAnswer({ session, players = [], rsvps = [], playerId, status, now = new Date() }) {
  const others = rsvps.filter((r) => r?.playerId !== playerId);
  if (status !== 'in' && status !== 'out') return sessionLineup({ session, players, rsvps: others });
  const previous = rsvps.find((r) => r?.playerId === playerId) || null;
  const respondedAt = answerRespondedAt(previous, status, now);
  return sessionLineup({ session, players, rsvps: [...others, { playerId, status, respondedAt }] });
}

/**
 * Where `playerId` stands in a lineup: `{ lineup: 'in' | 'waitlist' | 'out' | null,
 * waitlistPosition }`, the position 1-based and present only on the waitlist. null means
 * no answer on record.
 */
export function lineupPosition(lineup, playerId) {
  const w = (lineup?.waitlistIds || []).indexOf(playerId);
  if (w >= 0) return { lineup: 'waitlist', waitlistPosition: w + 1 };
  if ((lineup?.inIds || []).includes(playerId)) return { lineup: 'in', waitlistPosition: null };
  if ((lineup?.outIds || []).includes(playerId)) return { lineup: 'out', waitlistPosition: null };
  return { lineup: null, waitlistPosition: null };
}

/**
 * Would an In from `playerId`, landing now, go on the waitlist? Used by every RSVP write
 * path to stamp `waitlisted` on the answer, which later tells the promotion email who was
 * once waiting (see the plan's Task 8).
 *
 * Only spares can be waitlisted. If the player already had an In on record, their
 * existing `respondedAt` is kept — re-answering the same status must not lose their
 * place — otherwise the new answer is stamped `now`, i.e. behind every earlier answer.
 *
 * Who counts as a spare is decided by the session alone in both invite modes (roster
 * mode: `spareIds`; custom: `spareIds` minus `invitedPlayerIds`), so a caller that has
 * just the answering player's doc — /api/rsvp, My sessions — agrees with one holding the
 * whole roster on that. `players` otherwise only lets sessionLineup drop stale roster-mode
 * Ins from club spares it is shown; see its note for why a partial list stays safe.
 */
export function spareAnswerWaitlisted({ session, players = [], rsvps = [], playerId, now = new Date() }) {
  return lineupWithAnswer({ session, players, rsvps, playerId, status: 'in', now }).waitlistIds.includes(playerId);
}
