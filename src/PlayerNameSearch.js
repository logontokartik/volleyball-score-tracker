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

function GroupLabel({ children }) {
  return (
    <p className="px-3 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">{children}</p>
  );
}

export default function PlayerNameSearch({ query: q, players, busyUid, onPickProfile, onAddNew }) {
  const { profiles, loading, failed } = useProfileMatches(q);
  const groups = useMemo(() => groupNameSearch({ query: q, players, profiles }), [q, players, profiles]);

  if (groups.newName.length < NAME_SEARCH_MIN) return null;

  return (
    <div
      className="overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950/60"
      role="group"
      aria-label="Matching players"
    >
      {groups.onRoster.length > 0 && (
        <>
          <GroupLabel>Already on this roster</GroupLabel>
          <ul>
            {groups.onRoster.map(({ player, profile }) => (
              <li
                key={player.id}
                aria-disabled="true"
                className="flex min-h-[44px] items-center gap-3 px-3 py-1.5 text-sm opacity-70"
              >
                <ProfileAvatar
                  photoURL={player.photoURL || profile?.photoURL}
                  name={player.name}
                  className="h-8 w-8 text-[11px]"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-white">{player.name}</span>
                  {profile && profile.displayName !== player.name && (
                    <span className="block truncate text-xs text-slate-400">
                      Profile: {profile.displayName}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-xs text-slate-400">already on roster</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {(groups.profiles.length > 0 || loading || failed) && <GroupLabel>VolleyScores players</GroupLabel>}
      {loading && !groups.profiles.length && <p className="px-3 pb-2 text-xs text-slate-500">Searching…</p>}
      {failed && <p className="px-3 pb-2 text-xs text-slate-500">Could not search profiles right now.</p>}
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
                  className="group flex min-h-[52px] w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-800/60 disabled:opacity-60"
                >
                  <ProfileAvatar photoURL={profile.photoURL} name={profile.displayName} className="h-10 w-10 text-xs" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-white group-hover:text-amber-200">
                      {profile.displayName}
                    </span>
                    {place && <span className="block truncate text-xs text-slate-400">{place}</span>}
                    {(profile.positions || []).length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {profile.positions.slice(0, 3).map((pos) => (
                          <span key={pos} className={chipClass}>
                            {pos}
                          </span>
                        ))}
                      </span>
                    )}
                    {sameName && (
                      <span className="mt-1 block text-xs text-amber-300/90">
                        Same name as {sameName.name} on your roster — maybe the same person?
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs font-bold text-amber-300">{busy ? 'Adding…' : 'Add'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <button
        type="button"
        onClick={onAddNew}
        className="flex min-h-[44px] w-full items-center border-t border-slate-800 px-3 text-left text-sm font-semibold text-amber-300 hover:bg-slate-800/60"
      >
        + Add &ldquo;{groups.newName}&rdquo; as a new player
      </button>
    </div>
  );
}
