// src/RosterPage.js
//
// /c/:slug/roster — the club's players, public. Laid out like a TeamSnap roster: avatar,
// name, "Manager" underneath, position, and GP (sessions played recently). Compact rows on
// a phone, a table from sm up. Admins get add/bulk/edit/remove on the same page rather
// than a separate admin screen, because the roster IS the thing they are editing.
import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import RosterAdminPanel, { PlayerAdminActions } from './RosterAdmin';
import { GP_WINDOW_DAYS, useRosterPlayers, useRosterStats } from './useRosterStats';
import { initialsFor, sortPlayers } from './playerUtils';
import { inputClass, pageGlow, pageInner, pageShell, sectionLabel } from './communityUi';

// Literal class strings, not `bg-${colour}-500`: Tailwind only ships classes it finds
// verbatim in the source, so a computed name would be purged from the production build.
const AVATAR_CLASSES = [
  'bg-sky-500/20 text-sky-200 ring-sky-400/40',
  'bg-emerald-500/20 text-emerald-200 ring-emerald-400/40',
  'bg-violet-500/20 text-violet-200 ring-violet-400/40',
  'bg-rose-500/20 text-rose-200 ring-rose-400/40',
  'bg-amber-500/20 text-amber-200 ring-amber-400/40',
  'bg-teal-500/20 text-teal-200 ring-teal-400/40',
  'bg-fuchsia-500/20 text-fuchsia-200 ring-fuchsia-400/40',
  'bg-indigo-500/20 text-indigo-200 ring-indigo-400/40',
];

// Keyed off the name (not the id) so the same person is the same colour everywhere a
// name is all there is, and stable across reloads — a random colour per render would
// make the list shimmer every time a snapshot arrives.
function avatarClass(name) {
  const s = String(name || '').toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_CLASSES[h % AVATAR_CLASSES.length];
}

// A player added from a public profile carries its photo; everyone else gets initials.
function Avatar({ name, photoURL }) {
  if (photoURL) {
    return (
      <img
        src={photoURL}
        alt=""
        className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-slate-600"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold ring-1 ${avatarClass(
        name
      )}`}
    >
      {initialsFor(name)}
    </span>
  );
}

function NameBlock({ player, isClubAdmin }) {
  return (
    <span className="min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-semibold text-white">{player.name}</span>
        {/* Shown to everyone, not just admins: a club spare answering a session link
            should be able to see why they aren't on every "whole roster" invite. */}
        {player.isSpare === true && (
          <span className="shrink-0 rounded-md border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-200">
            Spare
          </span>
        )}
      </span>
      {player.isManager && (
        <span className="block text-xs font-medium text-amber-300/90">Manager</span>
      )}
      {/* Admins only: someone who used "Leave this roster" is unlinked but still listed
          (the club keeps their history), so the admin can decide whether to remove them. */}
      {isClubAdmin && player.leftAt && !player.uid && (
        <span className="block text-xs text-slate-500">Left the roster from their account</span>
      )}
    </span>
  );
}

function ContactLine({ contact, player }) {
  const parts = [contact?.email, contact?.phone].filter(Boolean);
  // A linked player with no contact row (added from a profile) is still reachable:
  // reminders go to their account email, server-side, without the club ever seeing it.
  if (!parts.length && player.uid) {
    return <span className="block text-xs text-slate-400">Reached through their VolleyScores account</span>;
  }
  if (!parts.length) return <span className="text-xs text-slate-500">No contact details</span>;
  return <span className="block truncate text-xs text-slate-400">{parts.join(' · ')}</span>;
}

export default function RosterPage() {
  const { clubId, club, slug, isClubAdmin } = useClub();
  const { user } = useAuth();
  const { players, contacts, contactsLoaded, loading } = useRosterPlayers(clubId, isClubAdmin);
  const { gpById, loading: statsLoading } = useRosterStats(clubId);
  const [search, setSearch] = useState('');
  const [addRequest, setAddRequest] = useState(null);

  const sorted = useMemo(() => sortPlayers(players), [players]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (p) =>
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.position || '').toLowerCase().includes(q)
    );
  }, [sorted, search]);

  // A dash while loading rather than 0: "0 sessions" is a claim about the player, and it
  // would be briefly false for everyone on every page load.
  // `uid` is on the public player docs already loaded here, so knowing whether this
  // account is linked costs nothing extra. Hidden until players load, or every signed-in
  // player would see the banner flash on each visit.
  const showLinkBanner = !!user && !loading && !players.some((p) => p.uid === user.uid);

  const gp = (id) => (statsLoading ? '—' : gpById.get(id) || 0);
  const position = (p) => p.position || 'ANY';

  return (
    <div className={pageShell}>
      <div className={pageGlow} />
      <div className={`${pageInner} space-y-5`}>
        <header>
          <p className={sectionLabel}>Roster</p>
          <h1 className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl">
            {club?.name || 'Players'}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {players.length} {players.length === 1 ? 'player' : 'players'} · GP = sessions played in
            the last {GP_WINDOW_DAYS} days
          </p>
        </header>

        {showLinkBanner && (
          <Link
            to={`/c/${slug}/me`}
            className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-100 hover:bg-amber-500/15"
          >
            <span>On this roster? Link your account to answer In/Out and see your history.</span>
            <span className="shrink-0 font-bold text-amber-300">Link my account →</span>
          </Link>
        )}

        {isClubAdmin && (
          <RosterAdminPanel
            clubId={clubId}
            players={players}
            contacts={contacts}
            contactsLoaded={contactsLoaded}
            addRequest={addRequest}
          />
        )}

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search players or positions"
          aria-label="Search players"
          className={inputClass}
        />

        {loading && <p className="text-center text-sm text-slate-400">Loading players…</p>}
        {!loading && !visible.length && (
          <p className="text-center text-sm text-slate-400">
            {players.length ? 'No players match that search.' : 'No players on the roster yet.'}
          </p>
        )}
        {/* An admin searching for someone who is not here is usually about to add them;
            this hands the name to the add form, whose suggestions then check public
            profiles before a new entry is made. */}
        {isClubAdmin && !loading && !visible.length && search.trim() && (
          <button
            type="button"
            onClick={() => setAddRequest({ name: search.trim(), nonce: Date.now() })}
            className="mx-auto flex min-h-[44px] items-center rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 text-sm font-semibold text-amber-200 hover:bg-amber-500/15"
          >
            Add &ldquo;{search.trim()}&rdquo;
          </button>
        )}

        {visible.length > 0 && (
          <>
            {/* Phone: compact rows, GP as a big number on the right like TeamSnap. */}
            <ul className="divide-y divide-slate-800 rounded-2xl border border-slate-700/60 bg-slate-900/60 sm:hidden">
              {visible.map((p) => (
                <li key={p.id} className="px-3 py-2">
                  <div className="flex min-h-[44px] items-center gap-3">
                    <Avatar name={p.name} photoURL={p.photoURL} />
                    <span className="min-w-0 flex-1">
                      <NameBlock player={p} isClubAdmin={isClubAdmin} />
                      <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        {position(p)}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-lg font-bold tabular-nums text-white">{gp(p.id)}</span>
                      <span className="block text-[10px] font-semibold uppercase text-slate-500">GP</span>
                    </span>
                  </div>
                  {isClubAdmin && (
                    <div className="pl-[52px]">
                      <ContactLine contact={contacts.get(p.id)} player={p} />
                      <PlayerAdminActions
                        clubId={clubId}
                        player={p}
                        players={players}
                        contacts={contacts}
                        contactsLoaded={contactsLoaded}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>

            {/* sm and up: a real table, so position and GP line up in columns. */}
            <div className="hidden overflow-hidden rounded-2xl border border-slate-700/60 bg-slate-900/60 sm:block">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-700/60 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Player</th>
                    <th className="px-4 py-3">Position</th>
                    <th className="px-4 py-3 text-right">GP</th>
                    {isClubAdmin && <th className="px-4 py-3">Contact</th>}
                    {isClubAdmin && (
                      <th className="px-4 py-3">
                        <span className="sr-only">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {visible.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-3">
                          <Avatar name={p.name} photoURL={p.photoURL} />
                          <NameBlock player={p} isClubAdmin={isClubAdmin} />
                        </div>
                      </td>
                      <td className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
                        {position(p)}
                      </td>
                      <td className="px-4 py-2 text-right text-base font-bold tabular-nums text-white">
                        {gp(p.id)}
                      </td>
                      {isClubAdmin && (
                        <td className="max-w-[16rem] px-4 py-2">
                          <ContactLine contact={contacts.get(p.id)} player={p} />
                        </td>
                      )}
                      {isClubAdmin && (
                        <td className="px-4 py-2">
                          <PlayerAdminActions
                            clubId={clubId}
                            player={p}
                            players={players}
                            contacts={contacts}
                            contactsLoaded={contactsLoaded}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {!isClubAdmin && (
          <p className="text-center text-xs text-slate-500">
            The roster is maintained by the club&apos;s admins.
          </p>
        )}
      </div>
    </div>
  );
}
