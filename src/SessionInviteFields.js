// src/SessionInviteFields.js
//
// The "who is asked" half of the series form and the one-off session form (one component
// so the two can never disagree): invite mode, the players-needed cap, regulars vs spares,
// and a search box that finds — or adds — the people to ask.
//
// Regulars and spares (decided 2027-01-01): spares are per series, so the same person can
// be a regular on Fridays and a spare on Tuesdays. In "Pick players" every roster row is a
// Regular / Spare / — switch. In "Whole roster" every non-spare player is a regular
// already, so the list narrows to a Spares section: the club's spares (`isSpare`, whom the
// roster invite leaves out) plus anyone this series already lists as a spare.
//
// Anyone ADDED from here joins the roster as a club spare (`isSpare: true`) — someone you
// are asking to fill in is not someone every "whole roster" session should start inviting.
// The write goes through addRosterPlayer.js, the same code path as the Roster tab, with
// the same duplicate checks: same email blocks, same name asks. The player exists as soon
// as they are added, even if this form is then cancelled; they simply stay on the roster
// as a club spare, which is the state the admin can see and undo on the Roster tab.
//
// Styled for the admin page's light surface.
import React, { useState } from 'react';
import { getDocs } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import { playerContactsCol } from './clubPaths';
import { addPlayer, addPlayerFromProfile, notifyAdded } from './addRosterPlayer';
import PlayerNameSearch from './PlayerNameSearch';
import ConfirmDialog from './components/ConfirmDialog';
import {
  findSameEmail,
  findSameName,
  normalizePlayerInput,
  playerMatchesName,
  validatePlayerInput,
} from './playerUtils';
import { inviteRole, searchPickLabel, spareSectionPlayers, withInviteRole } from './sessionForm';

const inputCls = 'border border-gray-300 p-2 rounded w-full min-h-[44px] bg-white';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const btnCls =
  'text-sm bg-white border px-3 py-2 rounded-lg min-h-[44px] hover:bg-gray-50 disabled:opacity-50';
const primaryCls =
  'text-sm bg-gray-900 text-white px-4 py-2 rounded-lg min-h-[44px] font-semibold hover:bg-gray-800 disabled:opacity-50';

const CUSTOM_ROLES = [
  ['regular', 'Regular', 'Regular'],
  ['spare', 'Spare', 'Spare'],
  ['none', '—', 'Not invited'],
];
const ROSTER_ROLES = [
  ['spare', 'Spare', 'Spare'],
  ['none', '—', 'Not a spare'],
];

/** A compact segmented switch; each segment is a full 44px touch target. */
function RoleToggle({ label, value, options, onChange }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 overflow-hidden rounded-lg border border-gray-300">
      {options.map(([v, text, aria]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          aria-label={aria}
          onClick={() => onChange(v)}
          className={`min-h-[44px] min-w-[44px] px-2.5 text-xs font-semibold border-l border-gray-300 first:border-l-0 ${
            value === v ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * The club's contact rows, read once at the moment an email has to be checked. A live
 * listener for every visit to the admin page would be a standing read of the club's
 * address book to serve a rare action; a one-off read is also never "not loaded yet".
 */
async function loadContacts(clubId) {
  const snap = await getDocs(playerContactsCol(clubId));
  return new Map(snap.docs.map((d) => [d.id, { email: d.data()?.email || '' }]));
}

/**
 * `update(fn)` merges `fn(currentForm)` into the form — role changes touch two lists at
 * once and must be computed from the latest state, not the render's copy.
 */
export default function SessionInviteFields({ form, setField, update, players, idPrefix }) {
  const { clubId } = useClub();
  const { user } = useAuth();
  const [search, setSearch] = useState('');
  const [busyUid, setBusyUid] = useState('');
  const [adding, setAdding] = useState(null); // { name, email } while the inline form is open
  const [addError, setAddError] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [twin, setTwin] = useState(null); // { player, clean } while asking "add anyway?"
  const [message, setMessage] = useState(null); // { ok, text }

  const custom = form.invite === 'custom';
  const setRole = (id, role) => update((f) => withInviteRole(f, id, role));
  const q = search.trim();
  const rows = (custom ? players : spareSectionPlayers(players, form.spareIds)).filter(
    (p) => !q || playerMatchesName(p, q)
  );
  const regularCount = custom ? (form.invitedPlayerIds || []).length : 0;
  const spareCount = (form.spareIds || []).length;

  // Picking someone already on the roster from the search: in either mode they start as a
  // spare (the search is how outsiders get added, and a spare is the lighter ask); in
  // "Pick players" the row below then offers Regular. Someone already assigned is left as
  // they are — a second tap on the search result must not demote a regular. In "Whole
  // roster" a non-spare player is a regular by default (not on any list), so the tap does
  // move them out of the regulars; searchPickLabel labels that "Move to spares".
  const pickPlayer = (player) => {
    if (inviteRole(form, player.id) === 'none') setRole(player.id, 'spare');
  };
  const playerAction = (player) => searchPickLabel(form, player);

  const addFromProfile = async (profile) => {
    // The suggestions already file a linked profile under "on this roster"; this covers a
    // snapshot that arrived between the render and the tap.
    if (players.some((p) => p.uid === profile.id)) return;
    setBusyUid(profile.id);
    setMessage(null);
    let playerId;
    try {
      playerId = await addPlayerFromProfile(clubId, profile, { isSpare: true });
    } catch (e) {
      setMessage({ ok: false, text: e?.message || 'Could not add that player.' });
      setBusyUid('');
      return;
    }
    setRole(playerId, 'spare');
    const name = profile.displayName || 'them';
    const problem = await notifyAdded(user, clubId, playerId);
    setMessage(
      problem
        ? { ok: false, text: `Added ${name} to the roster as a club spare. We could not email them (${problem}).` }
        : { ok: true, text: `Added ${name} to the roster as a club spare and emailed them.` }
    );
    setBusyUid('');
  };

  const createSpare = async (clean) => {
    setAddBusy(true);
    setAddError('');
    try {
      const playerId = await addPlayer(clubId, clean, { isSpare: true });
      setRole(playerId, 'spare');
      setAdding(null);
      setMessage({ ok: true, text: `Added ${clean.name} to the roster as a club spare.` });
    } catch (e) {
      setAddError(e?.message || 'Could not add that player.');
    } finally {
      setAddBusy(false);
    }
  };

  // The same checks as RosterAdmin's PlayerForm: an email already on another player is
  // refused (/api/link-player would merge the two), a name already on the roster is only
  // questioned, since two Sam Lees do exist.
  const submitSpare = async (e) => {
    e.preventDefault();
    const problem = validatePlayerInput(adding);
    if (problem) {
      setAddError(problem);
      return;
    }
    const clean = normalizePlayerInput(adding);
    if (clean.email) {
      setAddBusy(true);
      let otherId;
      try {
        otherId = findSameEmail(await loadContacts(clubId), clean.email);
      } catch (err) {
        setAddError(err?.message || 'Could not check that email.');
        setAddBusy(false);
        return;
      }
      setAddBusy(false);
      if (otherId) {
        const other = players.find((p) => p.id === otherId);
        setAddError(
          `${other?.name || 'Another player'} already uses ${clean.email}. Each address can belong to ` +
            'one player — it is how a player’s account finds their roster entry.'
        );
        return;
      }
    }
    setAddError('');
    const same = findSameName(players, clean.name);
    if (same) {
      setTwin({ player: same, clean });
      return;
    }
    await createSpare(clean);
  };

  return (
    <fieldset className="space-y-3">
      <legend className={labelCls}>Invite</legend>
      <div className="flex flex-wrap gap-2">
        {[
          ['roster', 'Whole roster'],
          ['custom', 'Pick players'],
        ].map(([value, label]) => (
          <label
            key={value}
            className={`flex items-center gap-2 px-3 min-h-[44px] rounded-lg border cursor-pointer ${
              form.invite === value ? 'border-gray-900 bg-gray-100 font-semibold' : 'border-gray-300'
            }`}
          >
            <input
              type="radio"
              name={`${idPrefix}-invite`}
              value={value}
              checked={form.invite === value}
              onChange={() => setField('invite', value)}
            />
            <span className="text-sm">{label}</span>
          </label>
        ))}
      </div>

      <div className="sm:w-1/2">
        <label className={labelCls} htmlFor={`${idPrefix}-needed`}>Players needed (optional)</label>
        <input
          id={`${idPrefix}-needed`}
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          placeholder="No limit"
          className={inputCls}
          value={form.playersNeeded}
          onChange={(e) => setField('playersNeeded', e.target.value)}
        />
        <p className="mt-1 text-xs text-gray-500">
          Once this many are In, spares who say In go on a waitlist. Leave blank for no limit.
        </p>
      </div>

      {custom ? (
        <p className="text-xs text-gray-500">
          Regulars are invited and reminded. Spares can answer too, but only get asked when
          you ping them.
          {' '}
          {regularCount} regular{regularCount === 1 ? '' : 's'} · {spareCount} spare{spareCount === 1 ? '' : 's'}
        </p>
      ) : (
        <p className="text-xs text-gray-500">
          Everyone on the roster, including players added later — except club spares, who are
          only asked when they are listed as spares below.
        </p>
      )}

      <div className="space-y-2">
        <label className="sr-only" htmlFor={`${idPrefix}-player-search`}>Find or add a player</label>
        <input
          id={`${idPrefix}-player-search`}
          type="search"
          autoComplete="off"
          placeholder="Find or add a player"
          className={inputCls}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setAdding(null);
          }}
        />
        {!adding && (
          <PlayerNameSearch
            tone="light"
            query={search}
            players={players}
            busyUid={busyUid}
            onPickProfile={addFromProfile}
            onPickPlayer={pickPlayer}
            playerAction={playerAction}
            onAddNew={() => {
              setAddError('');
              setAdding({ name: q, email: '' });
            }}
            addNewLabel={<>+ Add &ldquo;{q}&rdquo; as a spare</>}
          />
        )}
        {adding && (
          <form onSubmit={submitSpare} className="space-y-2 rounded-lg border border-gray-200 bg-white p-3">
            <p className="text-sm font-semibold text-gray-900">Add a spare</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className={labelCls} htmlFor={`${idPrefix}-spare-name`}>Name</label>
                <input
                  id={`${idPrefix}-spare-name`}
                  className={inputCls}
                  autoComplete="off"
                  value={adding.name}
                  onChange={(e) => setAdding((a) => ({ ...a, name: e.target.value }))}
                />
              </div>
              <div>
                <label className={labelCls} htmlFor={`${idPrefix}-spare-email`}>Email (optional, club only)</label>
                <input
                  id={`${idPrefix}-spare-email`}
                  className={inputCls}
                  inputMode="email"
                  autoComplete="off"
                  placeholder="player@example.com"
                  value={adding.email}
                  onChange={(e) => setAdding((a) => ({ ...a, email: e.target.value }))}
                />
              </div>
            </div>
            <p className="text-xs text-gray-500">
              They join the roster as a club spare, so &ldquo;Whole roster&rdquo; sessions won&apos;t
              invite them.
            </p>
            {addError && <p className="text-sm text-red-700">{addError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={addBusy} className={primaryCls}>
                {addBusy ? 'Adding…' : 'Add as spare'}
              </button>
              <button type="button" disabled={addBusy} onClick={() => setAdding(null)} className={btnCls}>
                Cancel
              </button>
            </div>
          </form>
        )}
        {message && (
          <p role="status" className={`text-sm ${message.ok ? 'text-green-700' : 'text-amber-700'}`}>
            {message.text}
          </p>
        )}
      </div>

      {!custom && (
        <div>
          <p className="text-sm font-medium text-gray-700">Spares</p>
          <p className="mb-2 text-xs text-gray-500">
            Club spares aren&apos;t invited with the whole roster. Mark who to ask as a spare
            for these sessions; use the search to add anyone else.
          </p>
        </div>
      )}
      {rows.length ? (
        <div className="max-h-72 overflow-y-auto rounded border border-gray-200 divide-y bg-white">
          {rows.map((p) => (
            <div key={p.id} className="flex items-center gap-3 px-3 py-1 min-h-[52px]">
              <span className="min-w-0 flex-1 text-sm">
                <span className="block truncate">{p.name}</span>
                {p.isSpare === true && <span className="block text-xs text-gray-500">Club spare</span>}
              </span>
              <RoleToggle
                label={`${p.name}: invite as`}
                value={inviteRole(form, p.id)}
                options={custom ? CUSTOM_ROLES : ROSTER_ROLES}
                onChange={(role) => setRole(p.id, role)}
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-gray-600">
          {q
            ? `No one in this list matches “${q}”.`
            : custom
              ? 'No players on the roster yet. Use the search to add someone.'
              : 'No club spares yet. Use the search to add someone as a spare.'}
        </p>
      )}

      <ConfirmDialog
        open={!!twin}
        title={`Another ${twin?.player.name || 'player'} is on the roster`}
        confirmLabel="Add anyway"
        busyLabel="Adding…"
        cancelLabel="Go back"
        busy={addBusy}
        onConfirm={() => {
          const { clean } = twin;
          setTwin(null);
          createSpare(clean);
        }}
        onCancel={() => setTwin(null)}
      >
        <p>
          Another player named {twin?.player.name} is already on the roster — add anyway? If it
          is the same person, pick them from the search instead, so their sessions stay in one
          place.
        </p>
      </ConfirmDialog>
    </fieldset>
  );
}
