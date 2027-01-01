// src/useClubSessions.js
//
// Live Firestore subscriptions for club sessions, in one place so the Live tab, the
// Schedule, the session page and the admin editor all read the same shapes. Every hook
// returns plain objects with `id` folded in and Timestamps left as Timestamps — the
// display layer converts with `toDate` from sessionUtils, which accepts either.
//
// None of the queries below needs a composite index: a range plus orderBy on the SAME
// single field (`startsAt`), or a lone equality (`seriesId`), is served by Firestore's
// automatic single-field indexes.
import { useEffect, useMemo, useState } from 'react';
import { limit, onSnapshot, orderBy, query, Timestamp, where } from 'firebase/firestore';
import { playersCol, rsvpsCol, seriesCol, sessionDoc, sessionsCol } from './clubPaths';
import { toDate } from './sessionUtils';

const withId = (d) => ({ id: d.id, ...d.data() });

// Assumed length of a session saved without a duration.
const DEFAULT_DURATION_MIN = 120;

/**
 * When a session stops being "upcoming": its END, not its start. A player arriving late,
 * or an admin marking attendance at the net, is still dealing with tonight's session —
 * flipping it into Past the minute it starts would hide the RSVP buttons exactly when
 * someone is most likely to tap them.
 */
export function sessionEndsAt(session) {
  const start = toDate(session?.startsAt);
  if (!start) return null;
  const minutes = Number(session?.durationMin) || DEFAULT_DURATION_MIN;
  return new Date(start.getTime() + minutes * 60 * 1000);
}

/**
 * The moment the hooks below split upcoming from past, fixed for the life of the page.
 *
 * Computed once per mount rather than ticking: a re-render every minute would resubscribe
 * every query (the boundary is part of the query), and a page left open across a session's
 * end simply shows it in the old column until the next visit — harmless.
 */
export function usePageNow() {
  const [now] = useState(() => new Date());
  return now;
}

/**
 * Sessions that have not ended yet, soonest first.
 *
 * The query reaches back a day on `startsAt` because Firestore cannot filter on
 * start + duration; the exact "has it ended" cut is applied client-side. A day covers any
 * realistic duration without dragging in last week.
 */
export function useUpcomingSessions(clubId, now, max = 200) {
  const fromMs = now.getTime() - 24 * 60 * 60 * 1000;
  const [state, setState] = useState({ sessions: [], loading: true, error: '' });

  useEffect(() => {
    if (!clubId) {
      setState({ sessions: [], loading: false, error: '' });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true }));
    const q = query(
      sessionsCol(clubId),
      where('startsAt', '>=', Timestamp.fromMillis(fromMs)),
      orderBy('startsAt', 'asc'),
      limit(max)
    );
    return onSnapshot(
      q,
      (snap) => setState({ sessions: snap.docs.map(withId), loading: false, error: '' }),
      (err) => setState({ sessions: [], loading: false, error: err?.message || 'Could not load sessions.' })
    );
  }, [clubId, fromMs, max]);

  const nowMs = now.getTime();
  const sessions = useMemo(
    () => state.sessions.filter((s) => (sessionEndsAt(s)?.getTime() ?? 0) > nowMs),
    [state.sessions, nowMs]
  );
  return { ...state, sessions };
}

/** Sessions that have ended, most recent first, capped at `max`. */
export function usePastSessions(clubId, now, max = 60) {
  const toMs = now.getTime();
  const [state, setState] = useState({ sessions: [], loading: true, error: '' });

  useEffect(() => {
    if (!clubId) {
      setState({ sessions: [], loading: false, error: '' });
      return undefined;
    }
    setState((s) => ({ ...s, loading: true }));
    const q = query(
      sessionsCol(clubId),
      where('startsAt', '<', Timestamp.fromMillis(toMs)),
      orderBy('startsAt', 'desc'),
      limit(max)
    );
    return onSnapshot(
      q,
      (snap) => setState({ sessions: snap.docs.map(withId), loading: false, error: '' }),
      (err) => setState({ sessions: [], loading: false, error: err?.message || 'Could not load sessions.' })
    );
  }, [clubId, toMs, max]);

  // The mirror of the upcoming filter: a session that started but has not ended belongs
  // to Upcoming, so it is dropped here rather than shown in both columns.
  const sessions = useMemo(
    () => state.sessions.filter((s) => (sessionEndsAt(s)?.getTime() ?? 0) <= toMs),
    [state.sessions, toMs]
  );
  return { ...state, sessions };
}

/** One session document, live. `session` is null while loading and when it is gone. */
export function useSession(clubId, sessionId) {
  const [state, setState] = useState({ session: null, loading: true, notFound: false });

  useEffect(() => {
    if (!clubId || !sessionId) {
      setState({ session: null, loading: false, notFound: true });
      return undefined;
    }
    setState({ session: null, loading: true, notFound: false });
    return onSnapshot(
      sessionDoc(clubId, sessionId),
      (snap) =>
        setState(
          snap.exists()
            ? { session: withId(snap), loading: false, notFound: false }
            : { session: null, loading: false, notFound: true }
        ),
      () => setState({ session: null, loading: false, notFound: true })
    );
  }, [clubId, sessionId]);

  return state;
}

/**
 * A session's RSVPs, live.
 *
 * Each session card opens its own listener rather than the page running one collection-
 * group query: a schedule shows a couple of dozen sessions at most, and per-session
 * listeners need no index and no rule beyond the public read the rsvps block already has.
 */
export function useSessionRsvps(clubId, sessionId) {
  return useSessionRsvpsState(clubId, sessionId).rsvps;
}

/**
 * useSessionRsvps plus `loading`: true from the moment a session is asked for until its
 * first snapshot arrives. Until then `rsvps` is [], which is indistinguishable from "no
 * answers yet" — fine for a count, but not for a write that decides `waitlisted` from the
 * other answers (My sessions), which must wait. The snapshot is tagged with the session
 * it belongs to, so switching sessions reads as loading again rather than showing the
 * previous session's answers.
 */
export function useSessionRsvpsState(clubId, sessionId) {
  const key = clubId && sessionId ? `${clubId}/${sessionId}` : null;
  const [state, setState] = useState({ key: null, rsvps: [] });

  useEffect(() => {
    if (!key) return undefined;
    return onSnapshot(
      rsvpsCol(clubId, sessionId),
      (snap) => setState({ key, rsvps: snap.docs.map(withId) }),
      () => setState({ key, rsvps: [] })
    );
  }, [clubId, sessionId, key]);

  const current = !!key && state.key === key;
  return { rsvps: current ? state.rsvps : [], loading: !!key && !current };
}

/**
 * The club's public player list, live. Contacts are deliberately not read here (they are
 * admin-only, see firestore.rules); session pages only need names, ids and
 * the `uid` link that says which roster entry is the signed-in account.
 */
export function useClubPlayerList(clubId) {
  const [state, setState] = useState({ players: [], loading: true });

  useEffect(() => {
    if (!clubId) {
      setState({ players: [], loading: false });
      return undefined;
    }
    return onSnapshot(
      playersCol(clubId),
      (snap) => {
        const players = snap.docs.map(withId);
        players.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        setState({ players, loading: false });
      },
      () => setState({ players: [], loading: false })
    );
  }, [clubId]);

  return state;
}

/** Every series in the club, live, active ones first then by title. */
export function useClubSeries(clubId) {
  const [state, setState] = useState({ series: [], loading: true, error: '' });

  useEffect(() => {
    if (!clubId) {
      setState({ series: [], loading: false, error: '' });
      return undefined;
    }
    return onSnapshot(
      seriesCol(clubId),
      (snap) => {
        const series = snap.docs.map(withId);
        series.sort(
          (a, b) =>
            Number(b.active !== false) - Number(a.active !== false) ||
            (a.title || '').localeCompare(b.title || '')
        );
        setState({ series, loading: false, error: '' });
      },
      (err) => setState({ series: [], loading: false, error: err?.message || 'Could not load series.' })
    );
  }, [clubId]);

  return state;
}
