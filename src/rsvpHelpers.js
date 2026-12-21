// src/rsvpHelpers.js
//
// Pure helpers shared by the RSVP link page and My sessions. No imports so they stay
// trivially testable.

// Type badge classes as literal strings so Tailwind keeps them (see TYPE_META's note on
// `accent` in sessionUtils).
export const TYPE_BADGE = {
  scrimmage: 'bg-sky-500/15 text-sky-300 ring-sky-400/30',
  practice: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30',
  dropin: 'bg-violet-500/15 text-violet-300 ring-violet-400/30',
  event: 'bg-rose-500/15 text-rose-300 ring-rose-400/30',
};

/** "Tue, Dec 22 · 7:15 PM" in the viewer's own locale and zone. */
export function formatSessionWhen(date, locale) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  return `${day} · ${time}`;
}

/** Which side the player was on, from the session's team lists: 'light' | 'dark' | null. */
export function sideFor(session, playerId) {
  if (!playerId) return null;
  if ((session?.lightPlayerIds || []).includes(playerId)) return 'light';
  if ((session?.darkPlayerIds || []).includes(playerId)) return 'dark';
  return null;
}

/**
 * Whether a past session counts as one the player played: not cancelled, and either they
 * said In or an admin put them on a team. The team assignment wins over a missing or
 * stale RSVP because it records who actually turned up.
 */
export function playedSession(session, playerId, myStatus) {
  if (!session || session.status === 'cancelled') return false;
  return myStatus === 'in' || sideFor(session, playerId) !== null;
}

/**
 * The RSVP link page's optimistic update: set this player's answer on one session and
 * move the public In/Out counts with it, so the numbers agree with the button the moment
 * it is tapped instead of after a round trip.
 */
export function applyMyStatus(sessions, sessionId, status) {
  return (sessions || []).map((s) => {
    if (s.id !== sessionId || s.myStatus === status) return s;
    const counts = { in: s.counts?.in || 0, out: s.counts?.out || 0 };
    if (s.myStatus === 'in' || s.myStatus === 'out') {
      counts[s.myStatus] = Math.max(0, counts[s.myStatus] - 1);
    }
    if (status === 'in' || status === 'out') counts[status] += 1;
    return { ...s, myStatus: status || null, counts };
  });
}
