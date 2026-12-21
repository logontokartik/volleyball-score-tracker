// src/SchedulePage.js
//
// /c/:slug/schedule — every session, upcoming or past, grouped by month.
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import SessionCard, { formatMonthHeading } from './SessionCard';
import { SESSION_TYPES, TYPE_META, toDate } from './sessionUtils';
import {
  useClubPlayerList,
  usePageNow,
  usePastSessions,
  useUpcomingSessions,
} from './useClubSessions';
import { chipActiveClass, chipClass, pageInnerNarrow, pageShell, sectionLabel } from './communityUi';

// The plan's "Games" chip (tournaments) is left out: tournaments are not sessions and
// already have Live and Completed. A chip that navigates away instead of filtering would
// be the one control in the row that behaves differently.
const FILTERS = [{ key: 'all', label: 'All' }].concat(
  SESSION_TYPES.map((t) => ({ key: t, label: TYPE_META[t].plural }))
);

/** [{ key, label, sessions }] in the order given; consecutive sessions share a month. */
function groupByMonth(sessions, now) {
  const groups = [];
  for (const s of sessions) {
    const d = toDate(s.startsAt);
    const key = d ? `${d.getFullYear()}-${d.getMonth()}` : 'unknown';
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: formatMonthHeading(d, now), sessions: [] };
      groups.push(g);
    }
    g.sessions.push(s);
  }
  return groups;
}

export function SegmentedControl({ value, onChange, options, label }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-xl border border-slate-700 bg-slate-900/80 p-1">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          role="tab"
          aria-selected={value === o.key}
          onClick={() => onChange(o.key)}
          className={`min-h-[44px] px-5 rounded-lg text-sm font-semibold transition-colors ${
            value === o.key ? 'bg-amber-500 text-slate-900' : 'text-slate-300 hover:text-white'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function SchedulePage() {
  const { clubId, slug, isClubAdmin } = useClub();
  const { user } = useAuth();
  const now = usePageNow();
  const [tab, setTab] = useState('upcoming');
  const [filter, setFilter] = useState('all');

  // Both lists are subscribed regardless of the tab, so flipping between them is instant
  // instead of flashing "Loading…" every time.
  const upcoming = useUpcomingSessions(clubId, now);
  const past = usePastSessions(clubId, now);
  const { players } = useClubPlayerList(clubId);
  const playerIds = useMemo(() => players.map((p) => p.id), [players]);
  const myPlayerId = user ? players.find((p) => p.uid === user.uid)?.id : undefined;

  const source = tab === 'upcoming' ? upcoming : past;
  const groups = useMemo(() => {
    const list = filter === 'all' ? source.sessions : source.sessions.filter((s) => s.type === filter);
    return groupByMonth(list, now);
  }, [source.sessions, filter, now]);

  return (
    <div className={pageShell}>
      <div className={`${pageInnerNarrow} space-y-5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-black text-white">Schedule</h1>
          {isClubAdmin && (
            <Link
              to={`/c/${slug}/admin#sessions`}
              className="min-h-[44px] inline-flex items-center text-sm font-semibold text-amber-300 hover:text-amber-200"
            >
              Manage sessions
            </Link>
          )}
        </div>

        <SegmentedControl
          label="Upcoming or past sessions"
          value={tab}
          onChange={setTab}
          options={[
            { key: 'upcoming', label: 'Upcoming' },
            { key: 'past', label: 'Past' },
          ]}
        />

        {/* Scrolls sideways on a phone rather than wrapping to a second row, which would
            push the first card below the fold. */}
        <div className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              aria-pressed={filter === f.key}
              className={`${filter === f.key ? chipActiveClass : chipClass} shrink-0 min-h-[44px] px-4 text-sm`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {source.error && (
          <p className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{source.error}</p>
        )}
        {source.loading ? (
          <p className="py-8 text-center text-slate-400">Loading sessions…</p>
        ) : groups.length === 0 ? (
          <p className="py-8 text-center text-slate-400">
            {tab === 'upcoming' ? 'Nothing scheduled yet.' : 'No past sessions.'}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="space-y-3">
              <h2 className={sectionLabel}>{g.label}</h2>
              {g.sessions.map((s) => (
                <SessionCard
                  key={s.id}
                  session={s}
                  slug={slug}
                  clubId={clubId}
                  playerIds={playerIds}
                  variant={tab === 'upcoming' ? 'upcoming' : 'past'}
                  myPlayerId={myPlayerId}
                />
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
