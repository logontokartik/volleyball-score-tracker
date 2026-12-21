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
    reminderHours: Number(series.reminderHours) || 0,
  };
}

/**
 * Who is invited to a session: the club's current player ids for 'roster' sessions, the
 * stored list otherwise. Sessions without an `invite` field (one-offs created before it
 * existed, or by hand) fall back to their stored list.
 */
export function resolveInvitedIds(session, playerIds) {
  if (session?.invite === 'roster') return [...playerIds];
  return [...(session?.invitedPlayerIds || [])];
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
