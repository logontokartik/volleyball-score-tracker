// src/PlayerNameSearch.js
//
// Suggestions under the add-player Name field: who is already on this roster, which
// opted-in VolleyScores profiles match, and "add as a new player". The point is to stop
// the duplicate before it is written — the second "Sam Lee" is cheap to create and
// expensive to untangle once RSVPs and tournament rosters point at both.
//
// Search scope is deliberate (decided 2026-12-21): this club's roster plus PUBLIC
// profiles only. Other clubs' player records are never searched — nobody on another
// club's roster agreed to be discoverable from this one, and rosters include minors.
// Nor is anything matched by email: "is there an account for this address" is itself
// information an admin should not be able to fish for.
import React, { useEffect, useMemo, useState } from 'react';
import { endAt, getDocs, limit, orderBy, query, startAt, where } from 'firebase/firestore';
import { profilesCol } from './clubPaths';
import ProfileAvatar from './components/ProfileAvatar';
import { NAME_SEARCH_MIN, groupNameSearch } from './playerUtils';
import { profileSearchPrefix, stateLabel } from './profileUtils';
import { chipClass } from './communityUi';

const DEBOUNCE_MS = 250;

// Two surfaces use this list: the Roster tab (dark slate/amber, like the rest of the club
// pages) and Admin › Sessions (the admin page's light surface). Literal class strings per
// tone, not computed ones, so Tailwind's purge finds every one of them in the source.
const TONES = {
  dark: {
    box: 'overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/60',
    group: 'px-3 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-slate-400',
    name: 'block truncate font-semibold text-white',
    sub: 'block truncate text-xs text-slate-400',
    muted: 'px-3 pb-2 text-xs text-slate-500',
    side: 'shrink-0 text-xs text-slate-400',
    rowButton: 'group flex min-h-[44px] w-full items-center gap-3 px-3 py-1.5 text-left text-sm hover:bg-slate-800/60 disabled:opacity-60',
    profileButton: 'group flex min-h-[52px] w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-800/60 disabled:opacity-60',
    profileName: 'block truncate font-semibold text-white group-hover:text-amber-200',
    chip: chipClass,
    twin: 'mt-1 block text-xs text-amber-300/90',
    action: 'shrink-0 text-xs font-bold text-amber-300',
    addNew: 'flex min-h-[44px] w-full items-center border-t border-slate-800 px-3 text-left text-sm font-semibold text-amber-300 hover:bg-slate-800/60',
  },
  light: {
    box: 'overflow-hidden rounded-lg border border-gray-200 bg-white',
    group: 'px-3 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-gray-500',
    name: 'block truncate font-semibold text-gray-900',
    sub: 'block truncate text-xs text-gray-500',
    muted: 'px-3 pb-2 text-xs text-gray-500',
    side: 'shrink-0 text-xs text-gray-500',
    rowButton: 'group flex min-h-[44px] w-full items-center gap-3 px-3 py-1.5 text-left text-sm hover:bg-gray-50 disabled:opacity-60',
    profileButton: 'group flex min-h-[52px] w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-gray-50 disabled:opacity-60',
    profileName: 'block truncate font-semibold text-gray-900',
    chip: 'inline-flex items-center rounded border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs font-semibold text-gray-700',
    twin: 'mt-1 block text-xs text-amber-700',
    action: 'shrink-0 text-xs font-bold text-gray-900',
    addNew: 'flex min-h-[44px] w-full items-center border-t border-gray-200 px-3 text-left text-sm font-semibold text-gray-900 hover:bg-gray-50',
  },
};
const PROFILE_RESULTS = 8;

/**
 * Public profiles whose display name starts with `q`. Uses the existing
 * (isPublic, displayNameLower) composite index; `isPublic == true` is also what the
 * profiles read rule demands of a query, so dropping it would be denied, not just slow.
 */
function useProfileMatches(q) {
  const prefix = profileSearchPrefix(q);
  const [state, setState] = useState({ prefix: '', profiles: [], loading: false, failed: false });

  useEffect(() => {
    if (prefix.length < NAME_SEARCH_MIN) {
      setState({ prefix, profiles: [], loading: false, failed: false });
      return undefined;
    }
    let cancelled = false;
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(async () => {
      try {
        const snap = await getDocs(
          query(
            profilesCol(),
            where('isPublic', '==', true),
            orderBy('displayNameLower'),
            startAt(prefix),
            endAt(`${prefix}`),
            limit(PROFILE_RESULTS)
          )
        );
        if (!cancelled) {
          setState({ prefix, profiles: snap.docs.map((d) => ({ id: d.id, ...d.data() })), loading: false, failed: false });
        }
      } catch (err) {
        // The roster half still works without profiles, so this degrades to a line of
        // text rather than blocking the add.
        console.error('profile search failed:', err);
        if (!cancelled) setState({ prefix, profiles: [], loading: false, failed: true });
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [prefix]);

  // Results for an older prefix are hidden rather than shown under the new one: a stale
  // "Sam Lee" offered while the field says "Samira" is how the wrong person gets added.
  return state.prefix === prefix ? state : { ...state, profiles: [], loading: prefix.length >= NAME_SEARCH_MIN };
}

/**
 * Props beyond the query and roster:
 *   onPickProfile(profile)  a public profile was chosen (the caller adds and notifies).
 *   onAddNew()              the "add as new" row was chosen.
 *   addNewLabel             that row's text; defaults to "+ Add "{name}" as a new player".
 *   onPickPlayer(player)    optional. Without it, roster matches are inert ("already on
 *                           roster") — on the Roster tab there is nothing to do with them.
 *                           With it (the sessions editor) they become buttons, labelled
 *                           by `playerAction(player)`; a null label leaves that row inert.
 *   tone                    'dark' (Roster tab, default) or 'light' (admin page).
 */
export default function PlayerNameSearch({
  query: q,
  players,
  busyUid,
  onPickProfile,
  onAddNew,
  addNewLabel,
  onPickPlayer,
  playerAction,
  tone = 'dark',
}) {
  const { profiles, loading, failed } = useProfileMatches(q);
  const groups = useMemo(() => groupNameSearch({ query: q, players, profiles }), [q, players, profiles]);
  const t = TONES[tone] || TONES.dark;

  if (groups.newName.length < NAME_SEARCH_MIN) return null;

  return (
    <div className={t.box} role="group" aria-label="Matching players">
      {groups.onRoster.length > 0 && (
        <>
          <p className={t.group}>Already on this roster</p>
          <ul>
            {groups.onRoster.map(({ player, profile }) => {
              const action = onPickPlayer ? playerAction?.(player) ?? null : null;
              const body = (
                <>
                  <ProfileAvatar
                    photoURL={player.photoURL || profile?.photoURL}
                    name={player.name}
                    className="h-8 w-8 text-[11px]"
                  />
                  <span className="min-w-0 flex-1">
                    <span className={t.name}>{player.name}</span>
                    {profile && profile.displayName !== player.name && (
                      <span className={t.sub}>Profile: {profile.displayName}</span>
                    )}
                  </span>
                </>
              );
              if (action) {
                return (
                  <li key={player.id}>
                    <button type="button" onClick={() => onPickPlayer(player)} className={t.rowButton}>
                      {body}
                      <span className={t.action}>{action}</span>
                    </button>
                  </li>
                );
              }
              return (
                <li
                  key={player.id}
                  aria-disabled="true"
                  className="flex min-h-[44px] items-center gap-3 px-3 py-1.5 text-sm opacity-70"
                >
                  {body}
                  <span className={t.side}>already on roster</span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {(groups.profiles.length > 0 || loading || failed) && <p className={t.group}>VolleyScores players</p>}
      {loading && !groups.profiles.length && <p className={t.muted}>Searching…</p>}
      {failed && <p className={t.muted}>Could not search profiles right now.</p>}
      {groups.profiles.length > 0 && (
        <ul>
          {groups.profiles.map(({ profile, sameName }) => {
            const place = [profile.city, stateLabel(profile.state)].filter(Boolean).join(', ');
            const busy = busyUid === profile.id;
            return (
              <li key={profile.id}>
                <button
                  type="button"
                  disabled={!!busyUid}
                  onClick={() => onPickProfile(profile)}
                  className={t.profileButton}
                >
                  <ProfileAvatar photoURL={profile.photoURL} name={profile.displayName} className="h-10 w-10 text-xs" />
                  <span className="min-w-0 flex-1">
                    <span className={t.profileName}>{profile.displayName}</span>
                    {place && <span className={t.sub}>{place}</span>}
                    {(profile.positions || []).length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {profile.positions.slice(0, 3).map((pos) => (
                          <span key={pos} className={t.chip}>
                            {pos}
                          </span>
                        ))}
                      </span>
                    )}
                    {sameName && (
                      <span className={t.twin}>
                        Same name as {sameName.name} on your roster — maybe the same person?
                      </span>
                    )}
                  </span>
                  <span className={t.action}>{busy ? 'Adding…' : 'Add'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <button type="button" onClick={onAddNew} className={t.addNew}>
        {addNewLabel || <>+ Add &ldquo;{groups.newName}&rdquo; as a new player</>}
      </button>
    </div>
  );
}
