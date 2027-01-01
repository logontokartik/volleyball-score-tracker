// src/MySessionsView.js
//
// /c/:slug/me — "My sessions": a signed-in player's upcoming sessions (with In/Out),
// what they have played, and the tournaments they were rostered on.
//
// Identity here is the roster entry, not the account: everything (RSVPs, Light/Dark,
// tournament rosters) is keyed by player id, and the account only reaches it through
// `players/{id}.uid`, which /api/link-player sets after a verified-email match (or an
// admin sets when adding the player from their public profile). So the page is in two
// states — not linked yet (offer to link) and linked (show the history, and a way to
// leave the roster).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Timestamp,
  deleteField,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import { playerDoc, playersCol, rsvpDoc, sessionsCol, tournamentsCol } from './clubPaths';
import {
  TYPE_META,
  answerRespondedAt,
  lineupPosition,
  lineupWithAnswer,
  resolveInvite,
  resolveInvitedIds,
  spareAnswerWaitlisted,
  toDate,
} from './sessionUtils';
import { useSessionRsvpsState } from './useClubSessions';
import { rosteredPlayerIds } from './playerUtils';
import { TYPE_BADGE, formatSessionWhen, playedSession, sideFor, spareStatusLine } from './rsvpHelpers';
import InOutButtons from './components/InOutButtons';
import ConfirmDialog from './components/ConfirmDialog';
import {
  cardQuiet,
  ghostButtonClass,
  pageGlow,
  pageInnerNarrow,
  pageShell,
  primaryButtonClass,
  sectionLabel,
} from './communityUi';

const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 180;
const UPCOMING_DAYS = 28;
// Bounds the per-session rsvp reads for history: a club playing three times a week fills
// 180 days with ~78 sessions, and each played-or-not answer costs one doc read.
const MAX_HISTORY_SESSIONS = 60;

function Shell({ children }) {
  return (
    <div className={pageShell}>
      <div className={pageGlow} />
      <div className={`${pageInnerNarrow} space-y-5`}>{children}</div>
    </div>
  );
}

function TypeBadge({ type }) {
  return (
    <span
      className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ring-1 ${
        TYPE_BADGE[type] || TYPE_BADGE.event
      }`}
    >
      {TYPE_META[type]?.label || 'Session'}
    </span>
  );
}

/** Not linked yet: explain, and offer the one-tap server-side link. */
function LinkAccountPanel({ clubId, clubName, user }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }

  const link = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/link-player', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await user.getIdToken()}`,
        },
        body: JSON.stringify({ club: clubId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not link your account.');
      // The players listener flips this page to the linked view on its own; the message
      // covers the moment in between.
      setMessage({ ok: true, text: `Linked to ${body.name || 'your roster entry'}.` });
    } catch (err) {
      setMessage({
        ok: false,
        text:
          err instanceof TypeError
            ? 'No connection. Check your signal and try again.'
            : err.message || 'Could not link your account.',
      });
    } finally {
      setBusy(false);
    }
  }, [clubId, user]);

  return (
    <div className={cardQuiet}>
      <h2 className="text-lg font-bold text-white">Link your account</h2>
      <p className="mt-2 text-sm text-slate-300">
        Your account is not connected to a player on the {clubName} roster yet. Linking uses
        your sign-in email
        {user.email ? (
          <>
            {' '}
            (<strong className="text-white">{user.email}</strong>)
          </>
        ) : null}{' '}
        — it has to match the address the club has on file for you.
      </p>
      <button type="button" onClick={link} disabled={busy} className={`${primaryButtonClass} mt-4 w-full sm:w-auto`}>
        {busy ? 'Linking…' : 'Link my account'}
      </button>
      {message && (
        <p
          className={`mt-3 rounded-lg border px-3 py-2 text-sm ${
            message.ok
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
          }`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}

/**
 * Sessions in [now - HISTORY_DAYS, now + UPCOMING_DAYS], live. One range on startsAt, so
 * no composite index. `now` is fixed at mount: a window that slid every render would
 * resubscribe constantly for no visible gain.
 */
function useWindowSessions(clubId) {
  const [now] = useState(() => new Date());
  const [state, setState] = useState({ sessions: [], loading: true });

  useEffect(() => {
    if (!clubId) return undefined;
    const q = query(
      sessionsCol(clubId),
      where('startsAt', '>=', Timestamp.fromDate(new Date(now.getTime() - HISTORY_DAYS * DAY_MS))),
      where('startsAt', '<=', Timestamp.fromDate(new Date(now.getTime() + UPCOMING_DAYS * DAY_MS))),
      orderBy('startsAt')
    );
    return onSnapshot(
      q,
      (snap) =>
        setState({
          sessions: snap.docs.map((d) => ({ id: d.id, ...d.data(), startsAt: toDate(d.data().startsAt) })),
          loading: false,
        }),
      () => setState({ sessions: [], loading: false })
    );
  }, [clubId, now]);

  return { ...state, now };
}

/**
 * One upcoming session with the In/Out pair.
 *
 * Spares get a line saying where they stand ("You're a spare", "You're in", "#2 on the
 * waitlist"). Where they stand depends on everyone's answers, so only for a spare on a
 * session with a players-needed cap does this open a listener on the session's rsvps —
 * a regular is never capped, and with no cap every spare In is in, so everyone else's
 * answers change nothing and the page keeps to its one-doc-per-session read.
 */
function UpcomingItem({ session: s, clubId, me, status, loaded, saving, error, sessionLink, onAnswer }) {
  const cancelled = s.status === 'cancelled';
  const label = TYPE_META[s.type]?.label || 'Session';
  const isSpare = resolveInvite(s, [me]).spareIds.includes(me.id);
  const capped = isSpare && Number(s.playersNeeded) > 0;
  const { rsvps, loading: rsvpsLoading } = useSessionRsvpsState(clubId, capped ? s.id : null);
  // A capped spare's In is stamped `waitlisted` from everyone else's answers, so until
  // those have loaded ([] until then) an In would be stamped "not waitlisted" whatever
  // the real lineup is. Hold the buttons (and the status line) until they arrive.
  const waiting = capped && rsvpsLoading;
  // Projected with this page's own (possibly still saving) answer, so the line moves with
  // the button instead of lagging a round trip behind it.
  const position = capped
    ? lineupPosition(lineupWithAnswer({ session: s, players: [me], rsvps, playerId: me.id, status }), me.id)
    : { lineup: status, waitlistPosition: null };
  const spareLine = loaded && !waiting ? spareStatusLine({ isSpare, status, ...position }) : null;

  return (
    <li className={cardQuiet}>
      <TypeBadge type={s.type} />
      <Link
        to={sessionLink(s.id)}
        className={`mt-1 block font-semibold text-white hover:text-amber-200 ${
          cancelled ? 'line-through opacity-60' : ''
        }`}
      >
        {s.title || label}
      </Link>
      <p className={`text-sm text-slate-300 ${cancelled ? 'line-through opacity-60' : ''}`}>
        {formatSessionWhen(s.startsAt)}
      </p>
      {s.location && <p className="truncate text-xs text-slate-400">{s.location}</p>}
      {cancelled ? (
        <p className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
          This {label.toLowerCase()} has been canceled
          {s.cancelReason ? ` — ${s.cancelReason}` : '.'}
        </p>
      ) : (
        <div className="mt-3">
          {spareLine && (
            <p className="mb-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-100">
              {spareLine}
            </p>
          )}
          <InOutButtons
            value={status}
            disabled={saving || !loaded || waiting}
            onChange={(next) => onAnswer(s, next, capped ? rsvps : null)}
          />
          {error && <p className="mt-2 text-sm text-rose-300">{error}</p>}
        </div>
      )}
    </li>
  );
}

function MyHistory({ clubId, slug, club, playerId, playerIsSpare, uid }) {
  const { sessions, loading, now } = useWindowSessions(clubId);
  const [statuses, setStatuses] = useState(() => new Map());
  const [saving, setSaving] = useState({});
  const [errors, setErrors] = useState({});
  const [tournaments, setTournaments] = useState([]);
  // Read bookkeeping for the per-session rsvp reads below. `fetched`: ids whose result has
  // been applied. `inFlight`: ids being read right now. `generation`: bumped whenever the
  // player or club changes, so a read started for the previous one is discarded.
  const fetched = useRef(new Set());
  const inFlight = useRef(new Set());
  const generation = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // This player as resolveInvite wants them: the doc's `isSpare` decides whether a
  // 'roster' session invites them at all.
  const me = useMemo(() => ({ id: playerId, isSpare: playerIsSpare }), [playerId, playerIsSpare]);

  // Invited is decided by resolveInvitedIds with this player standing in for the roster:
  // for 'roster' sessions that means "every current club player who is not a club spare,
  // plus the listed spares", and this player has a player doc (that is how we found them)
  // carrying `isSpare`, so the answer is exact without loading the whole roster. Passing
  // the bare id instead would treat a club spare as a whole-roster invitee and list
  // sessions the rules would refuse their answer for.
  const upcoming = useMemo(
    () =>
      sessions.filter((s) => s.startsAt && s.startsAt > now && resolveInvitedIds(s, [me]).includes(playerId)),
    [sessions, now, me, playerId]
  );
  const past = useMemo(
    () =>
      sessions
        .filter((s) => s.startsAt && s.startsAt <= now && s.status !== 'cancelled')
        .slice(-MAX_HISTORY_SESSIONS)
        .reverse(),
    [sessions, now]
  );

  // A changed player (multi-entry switcher) starts from scratch.
  useEffect(() => {
    generation.current += 1;
    fetched.current = new Set();
    inFlight.current = new Set();
    setStatuses(new Map());
  }, [clubId, playerId]);

  // One rsvp doc read per relevant session, for this player only — never the whole
  // subcollection. Only ids not read yet: the sessions listener fires on every score
  // edit, and re-reading 60 docs each time would be pure waste.
  //
  // Deliberately NOT cancelled when `wantedKey` changes: a new session arriving mid-read
  // re-runs this effect, and dropping the earlier results would leave those ids marked
  // as read with no status — their buttons stuck disabled. Results are applied as long
  // as the component is mounted and still showing the same player; ids count as fetched
  // only once applied, and in-flight ones are not requested twice.
  const wantedKey = useMemo(
    () => [...upcoming, ...past].map((s) => s.id).join(','),
    [upcoming, past]
  );
  useEffect(() => {
    if (!clubId || !playerId || !wantedKey) return;
    const ids = wantedKey
      .split(',')
      .filter((id) => !fetched.current.has(id) && !inFlight.current.has(id));
    if (!ids.length) return;
    const gen = generation.current;
    ids.forEach((id) => inFlight.current.add(id));
    Promise.all(
      ids.map((id) =>
        getDoc(rsvpDoc(clubId, id, playerId))
          .then((snap) => [id, snap.exists() ? snap.data()?.status || null : null])
          .catch(() => [id, null])
      )
    ).then((pairs) => {
      if (!mounted.current || gen !== generation.current) return;
      pairs.forEach(([id]) => {
        inFlight.current.delete(id);
        fetched.current.add(id);
      });
      setStatuses((prev) => {
        const next = new Map(prev);
        // Do not clobber an answer given while the read was in flight.
        pairs.forEach(([id, status]) => {
          if (!next.has(id)) next.set(id, status);
        });
        return next;
      });
    });
  }, [clubId, playerId, wantedKey]);

  // Tournaments: `rosters` is an array of { team, playerIds } maps, which Firestore
  // cannot query into, so the club's tournaments are read once and filtered here.
  useEffect(() => {
    if (!clubId) return undefined;
    let cancelled = false;
    getDocs(tournamentsCol(clubId))
      .then((snap) => {
        if (cancelled) return;
        setTournaments(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      })
      .catch(() => {
        if (!cancelled) setTournaments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [clubId]);

  const myTournaments = useMemo(
    () =>
      tournaments
        .filter((t) => !t.hidden && rosteredPlayerIds(t.rosters).has(playerId))
        .map((t) => ({
          ...t,
          team: (t.rosters || []).find((r) => (r?.playerIds || []).includes(playerId))?.team || '',
        }))
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)),
    [tournaments, playerId]
  );

  const played = useMemo(
    () => past.filter((s) => playedSession(s, playerId, statuses.get(s.id))),
    [past, playerId, statuses]
  );

  // `rsvps` is the session's live answers when UpcomingItem has them (a spare on a capped
  // session), else null — in which case this answer cannot be waitlisted: regulars never
  // are, and with no cap there is no waitlist.
  const answer = useCallback(
    async (session, status, rsvps) => {
      const sessionId = session.id;
      const previous = statuses.get(sessionId) ?? null;
      // Same answer again: nothing to write. This is also what keeps `respondedAt` (the
      // waitlist order) from being reset by a second tap.
      if (previous === status) return;
      setStatuses((m) => new Map(m).set(sessionId, status));
      setSaving((m) => ({ ...m, [sessionId]: true }));
      setErrors((m) => ({ ...m, [sessionId]: '' }));
      try {
        // Exactly the shape firestore.rules allows a linked player: via pinned to 'app',
        // uid their own. `waitlisted` tells the hourly cron this In was behind the cap, so
        // it emails the spare when a spot opens. The live doc, when there is one, guards
        // respondedAt against a status this page had stale (changed on another device).
        const live = rsvps ? rsvps.find((r) => r.playerId === playerId) || null : null;
        await setDoc(rsvpDoc(clubId, sessionId, playerId), {
          playerId,
          status,
          via: 'app',
          uid,
          respondedAt: answerRespondedAt(live, status, serverTimestamp()),
          waitlisted:
            status === 'in' && !!rsvps && spareAnswerWaitlisted({ session, players: [me], rsvps, playerId }),
        });
      } catch (err) {
        setStatuses((m) => new Map(m).set(sessionId, previous));
        setErrors((m) => ({
          ...m,
          [sessionId]:
            err?.code === 'permission-denied'
              ? 'Your account is no longer linked to this player.'
              : 'Could not save your answer. Try again.',
        }));
      } finally {
        setSaving((m) => ({ ...m, [sessionId]: false }));
      }
    },
    [clubId, playerId, uid, statuses, me]
  );

  const sessionLink = (id) => `/c/${slug}/s/${id}`;

  return (
    <>
      <section className="space-y-3">
        <h2 className={sectionLabel}>Upcoming · next 4 weeks</h2>
        {loading && <p className="text-sm text-slate-400">Loading sessions…</p>}
        {!loading && !upcoming.length && (
          <p className="text-sm text-slate-400">Nothing scheduled for you in the next four weeks.</p>
        )}
        <ul className="space-y-3">
          {upcoming.map((s) => (
            <UpcomingItem
              key={s.id}
              session={s}
              clubId={clubId}
              me={me}
              status={statuses.get(s.id) || null}
              loaded={statuses.has(s.id)}
              saving={!!saving[s.id]}
              error={errors[s.id]}
              sessionLink={sessionLink}
              onAnswer={answer}
            />
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className={sectionLabel}>Played · last {HISTORY_DAYS} days</h2>
        {!loading && !played.length && (
          <p className="text-sm text-slate-400">No sessions played in the last {HISTORY_DAYS} days.</p>
        )}
        <ul className="divide-y divide-slate-800 rounded-2xl border border-slate-700/60 bg-slate-900/60">
          {played.map((s) => {
            const side = sideFor(s, playerId);
            const score = s.score && typeof s.score === 'object' ? s.score : null;
            return (
              <li key={s.id}>
                <Link
                  to={sessionLink(s.id)}
                  className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-2 hover:bg-slate-800/40"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-white">
                      {s.title || TYPE_META[s.type]?.label || 'Session'}
                    </span>
                    <span className="block text-xs text-slate-400">{formatSessionWhen(s.startsAt)}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    {score && (
                      <span className="block text-sm font-bold tabular-nums text-white">
                        Light {score.light ?? '–'} · {score.dark ?? '–'} Dark
                      </span>
                    )}
                    {side && (
                      <span
                        className={`mt-0.5 inline-block rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                          side === 'light' ? 'bg-slate-100 text-slate-900' : 'bg-slate-700 text-white'
                        }`}
                      >
                        {side === 'light' ? 'You: Light' : 'You: Dark'}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className={sectionLabel}>Tournaments</h2>
        {!myTournaments.length && (
          <p className="text-sm text-slate-400">You have not been rostered on a tournament yet.</p>
        )}
        <ul className="space-y-2">
          {myTournaments.map((t) => {
            const live = club?.activeTournamentId === t.id;
            const date = t.createdAt?.seconds
              ? new Date(t.createdAt.seconds * 1000).toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : '';
            return (
              <li key={t.id}>
                <Link
                  to={live ? `/c/${slug}` : `/c/${slug}/completed`}
                  className="flex min-h-[56px] items-center justify-between gap-3 rounded-2xl border border-slate-700/60 bg-slate-900/60 px-4 py-2 hover:border-amber-500/40"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-white">{t.name || 'Tournament'}</span>
                    <span className="block text-xs text-slate-400">
                      {[t.team, date].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {live && (
                    <span className="shrink-0 rounded-md bg-amber-400/15 px-2 py-0.5 text-[11px] font-bold uppercase text-amber-200">
                      Live
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

/**
 * "Leave this roster": the account lets go of the roster entry. This is the one write a
 * non-admin may make to players/, and firestore.rules holds it to exactly this shape —
 * `uid` removed (never set), `profileLinked` removed, `leftAt` stamped, nothing else. The
 * entry itself stays: the club keeps its record of who played which session, and an
 * admin can remove the name if that is wanted too. It is also the way out the
 * "you were added" email points to, for someone added from their public profile.
 */
function LeaveRoster({ clubId, clubName, player, onLeft }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const leave = async () => {
    setBusy(true);
    setError('');
    try {
      await updateDoc(playerDoc(clubId, player.id), {
        uid: deleteField(),
        profileLinked: deleteField(),
        leftAt: serverTimestamp(),
      });
      setOpen(false);
      onLeft(player.name);
    } catch (err) {
      setError(
        err?.code === 'permission-denied'
          ? 'This roster entry is no longer linked to your account.'
          : 'Could not leave the roster. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-t border-slate-800 pt-4">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`${ghostButtonClass} text-sm text-rose-300 hover:text-rose-200`}
      >
        Leave this roster
      </button>
      {error && <p className="mt-2 text-sm text-rose-300">{error}</p>}
      <ConfirmDialog
        open={open}
        title={`Leave the ${clubName} roster?`}
        confirmLabel="Leave roster"
        busyLabel="Leaving…"
        busy={busy}
        onConfirm={leave}
        onCancel={() => setOpen(false)}
      >
        <p>
          Your account is disconnected from {player.name}. You will stop getting reminders
          and cannot answer In/Out for this club.
        </p>
        <p>
          The club keeps its record of the sessions you played. To have your name taken off
          the roster too, ask a club admin.
        </p>
      </ConfirmDialog>
    </section>
  );
}

export default function MySessionsView() {
  const { user, loading: authLoading, signIn, error: authError } = useAuth();
  const { clubId, club, slug } = useClub();
  const [linked, setLinked] = useState({ loading: true, players: [] });
  const [chosenId, setChosenId] = useState(null);
  // Name of the entry just left, so the page that follows (the link offer, once the
  // listener drops the entry) says what happened instead of looking like a reset.
  const [leftName, setLeftName] = useState('');
  const uid = user?.uid || null;

  // Live so a successful link (or an admin clearing one) shows without a reload.
  useEffect(() => {
    if (!clubId || !uid) {
      setLinked({ loading: false, players: [] });
      return undefined;
    }
    setLinked({ loading: true, players: [] });
    return onSnapshot(
      query(playersCol(clubId), where('uid', '==', uid)),
      (snap) =>
        setLinked({ loading: false, players: snap.docs.map((d) => ({ id: d.id, ...d.data() })) }),
      () => setLinked({ loading: false, players: [] })
    );
  }, [clubId, uid]);

  const clubName = club?.name || slug;
  const player =
    linked.players.find((p) => p.id === chosenId) || linked.players[0] || null;

  if (authLoading) {
    return (
      <Shell>
        <p className="p-8 text-center text-slate-400">Loading…</p>
      </Shell>
    );
  }

  if (!user) {
    return (
      <Shell>
        <div className={cardQuiet}>
          <p className={sectionLabel}>{clubName}</p>
          <h1 className="mt-1 text-xl font-bold text-white">My sessions</h1>
          <p className="mt-2 text-sm text-slate-300">
            Sign in to see the sessions you have played, answer for upcoming ones, and find the
            tournaments you were on. Use the email address the club has for you.
          </p>
          <button type="button" onClick={signIn} className={`${primaryButtonClass} mt-4 w-full sm:w-auto`}>
            Sign in with Google
          </button>
          {authError && <p className="mt-3 text-sm text-rose-300">{authError}</p>}
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <header>
        <p className={sectionLabel}>{clubName}</p>
        <h1 className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl">
          {player ? player.name : 'My sessions'}
        </h1>
        {linked.players.length > 1 && (
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Roster entry">
            {linked.players.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setChosenId(p.id)}
                aria-pressed={p.id === player?.id}
                className={`min-h-[44px] rounded-xl border px-3 text-sm font-semibold ${
                  p.id === player?.id
                    ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                    : 'border-slate-600 bg-slate-800/60 text-slate-200'
                }`}
              >
                {p.name}
                {p.position ? ` · ${p.position}` : ''}
              </button>
            ))}
          </div>
        )}
      </header>

      {linked.loading ? (
        <p className="text-sm text-slate-400">Checking the roster…</p>
      ) : player ? (
        <>
          <MyHistory
            clubId={clubId}
            slug={slug}
            club={club}
            playerId={player.id}
            playerIsSpare={player.isSpare === true}
            uid={uid}
          />
          <LeaveRoster
            key={player.id}
            clubId={clubId}
            clubName={clubName}
            player={player}
            onLeft={(name) => {
              setLeftName(name);
              setChosenId(null);
            }}
          />
        </>
      ) : (
        <>
          {leftName && (
            <p
              role="status"
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
            >
              You left the {clubName} roster. Your account is no longer linked to {leftName}.
            </p>
          )}
          <LinkAccountPanel clubId={clubId} clubName={clubName} user={user} />
        </>
      )}
    </Shell>
  );
}
