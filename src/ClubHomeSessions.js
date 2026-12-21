// src/ClubHomeSessions.js
//
// What the Live tab shows when no tournament is being scored: the next session and the
// last few results. Most weeks a club is running scrimmages, not a tournament, and a page
// that says "No active tournament" every Tuesday reads as broken.
import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext';
import SessionCard from './SessionCard';
import {
  useClubPlayerList,
  usePageNow,
  usePastSessions,
  useUpcomingSessions,
} from './useClubSessions';

/**
 * `fallback` renders in place of the panel when the club has no sessions at all, so a
 * tournament-only club keeps exactly the empty state it had before sessions existed.
 */
export default function ClubHomeSessions({ clubId, slug, fallback = null }) {
  const { user } = useAuth();
  const now = usePageNow();
  // Both limits are above what is shown because both queries over-fetch and filter on
  // the session's END: upcoming reaches back a day, so yesterday's ended session can come
  // first; past can return one that has started but not finished.
  const upcoming = useUpcomingSessions(clubId, now, 5);
  const past = usePastSessions(clubId, now, 4);
  const { players } = useClubPlayerList(clubId);
  const playerIds = useMemo(() => players.map((p) => p.id), [players]);
  const myPlayerId = user ? players.find((p) => p.uid === user.uid)?.id : undefined;

  if (upcoming.loading || past.loading) return null;
  const next = upcoming.sessions[0];
  const recent = past.sessions.slice(0, 3);
  if (!next && !recent.length) return fallback;

  const cardProps = { slug, clubId, playerIds, myPlayerId };

  return (
    // The tracker page is a light surface; the session cards are the dark ones used on the
    // Schedule, so they get a dark panel to sit in rather than floating on grey.
    <div className="rounded-2xl bg-slate-950 p-3 sm:p-4 text-slate-100">
      <div className="grid gap-5 sm:grid-cols-2">
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-black text-white">Up Next</h2>
            <Link
              to={`/c/${slug}/schedule`}
              className="min-h-[44px] inline-flex items-center text-sm font-semibold text-amber-300 hover:text-amber-200"
            >
              See Schedule
            </Link>
          </div>
          {next ? (
            <SessionCard session={next} variant="upcoming" {...cardProps} />
          ) : (
            <p className="rounded-2xl border border-slate-700/60 bg-slate-900/60 p-4 text-sm text-slate-400">
              Nothing scheduled yet.
            </p>
          )}
        </section>
        {recent.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-black text-white min-h-[44px] flex items-center">Past</h2>
            {recent.map((s) => (
              <SessionCard key={s.id} session={s} variant="past" {...cardProps} />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
