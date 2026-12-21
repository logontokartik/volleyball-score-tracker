// src/useRosterStats.js
//
// Data for the Roster tab: the club's players (live), their private contacts for admins,
// and "GP" — how many sessions each player actually turned up to recently.
import { useEffect, useState } from 'react';
import { Timestamp, getDocs, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { playerContactsCol, playersCol, rsvpsCol, sessionsCol } from './clubPaths';

export const GP_WINDOW_DAYS = 90;
// A club running three sessions a week fills 90 days with ~39; 60 leaves headroom for a
// busier club while keeping the worst case to 60 small reads on one page view.
const MAX_SESSIONS = 60;

/**
 * Live players, plus `contacts` (id -> { email, phone }) when `withContacts` is true.
 *
 * Contacts are only subscribed for callers who will show them: the collection is
 * admin-only in firestore.rules, so opening the listener for anyone else would just log a
 * permission error on every visit. `contactsLoaded` turns true once the first contacts
 * snapshot has arrived; until then an empty map means "not yet", not "none", and an edit
 * form seeded from it would show blanks.
 */
export function useRosterPlayers(clubId, withContacts) {
  const [players, setPlayers] = useState([]);
  const [contacts, setContacts] = useState(() => new Map());
  const [contactsLoaded, setContactsLoaded] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clubId) {
      setPlayers([]);
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    return onSnapshot(
      playersCol(clubId),
      (snap) => {
        setPlayers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      () => setLoading(false)
    );
  }, [clubId]);

  useEffect(() => {
    setContactsLoaded(false);
    if (!clubId || !withContacts) {
      setContacts(new Map());
      return undefined;
    }
    return onSnapshot(
      playerContactsCol(clubId),
      (snap) => {
        setContacts(
          new Map(
            snap.docs.map((d) => [d.id, { email: d.data()?.email || '', phone: d.data()?.phone || '' }])
          )
        );
        setContactsLoaded(true);
      },
      // Left not-loaded on a denial: the Edit button stays off rather than offering a
      // form that would present every address as blank.
      () => setContacts(new Map())
    );
  }, [clubId, withContacts]);

  return { players, contacts, contactsLoaded, loading };
}

/**
 * Sessions played per player: RSVP 'in' on a past, non-cancelled session in the last
 * GP_WINDOW_DAYS days. Returns `{ gpById: Map<playerId, number>, loading }`.
 *
 * "In" is the best signal available rather than true attendance — nobody takes a register
 * at a scrimmage — and it is the number a player recognises as theirs.
 *
 * A one-shot read, not a listener: the count only moves when a session ends, and a live
 * subscription per session would be up to 60 open listeners for a number nobody watches
 * change. RSVPs live in a subcollection per session, so this is N small reads (capped);
 * a collection-group query would be one read but needs an index and a rules change to
 * scope it to the club, which is not worth it for this.
 */
export function useRosterStats(clubId) {
  const [state, setState] = useState({ gpById: new Map(), loading: true });

  useEffect(() => {
    if (!clubId) {
      setState({ gpById: new Map(), loading: false });
      return undefined;
    }
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));

    (async () => {
      try {
        const now = new Date();
        const from = new Date(now.getTime() - GP_WINDOW_DAYS * 24 * 60 * 60 * 1000);
        // Single-field range + order on the same field: no composite index needed.
        const snap = await getDocs(
          query(
            sessionsCol(clubId),
            where('startsAt', '>=', Timestamp.fromDate(from)),
            where('startsAt', '<=', Timestamp.fromDate(now)),
            orderBy('startsAt', 'desc'),
            limit(MAX_SESSIONS)
          )
        );
        // Cancelled filtered here rather than in the query: `status != 'cancelled'` plus
        // a range on startsAt would need a composite index for a handful of skipped docs.
        const played = snap.docs.filter((d) => d.data()?.status !== 'cancelled');
        const rsvpSnaps = await Promise.all(played.map((d) => getDocs(rsvpsCol(clubId, d.id))));
        const gpById = new Map();
        rsvpSnaps.forEach((rs) =>
          rs.docs.forEach((r) => {
            if (r.data()?.status !== 'in') return;
            gpById.set(r.id, (gpById.get(r.id) || 0) + 1);
          })
        );
        if (!cancelled) setState({ gpById, loading: false });
      } catch (e) {
        // GP is decoration on a roster; a failed read shows dashes, not an error banner.
        console.error('roster stats failed:', e);
        if (!cancelled) setState({ gpById: new Map(), loading: false });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [clubId]);

  return state;
}
