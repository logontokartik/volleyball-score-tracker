// src/RosterAdmin.js
//
// Club-admin controls for the Roster tab: add one player, paste many, edit, toggle
// manager, remove.
//
// Every write pairs `players/{id}` (public) with `playerContacts/{id}` (club-private)
// under the SAME id, in one batch. The split is the security model — see firestore.rules
// — and batching is what keeps the two from drifting: a contact row with no player is an
// email with no name, and a half-saved edit would show the new name beside the old phone.
// The UI being admin-only is convenience; the rules reject these writes from anyone else.
import React, { useMemo, useState } from 'react';
import { deleteField, doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { playerContactDoc, playerDoc, playersCol } from './clubPaths';
import ConfirmDialog from './components/ConfirmDialog';
import {
  POSITIONS,
  normalizePlayerInput,
  parseBulkPlayers,
  validatePlayerInput,
} from './playerUtils';
import {
  cardQuiet,
  ghostButtonClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './communityUi';

const EMPTY_FORM = { name: '', position: '', email: '', phone: '', isManager: false };

// Two writes per player, so 200 players is 400 of a batch's 500-write ceiling.
const ROWS_PER_BATCH = 200;

function publicFields(clean) {
  return {
    name: clean.name,
    nameLower: clean.nameLower,
    position: clean.position,
    isManager: clean.isManager,
    updatedAt: serverTimestamp(),
  };
}

/** Add a new player (and contact row, if there is anything private to store) to a batch. */
function addToBatch(batch, clubId, clean) {
  const ref = doc(playersCol(clubId));
  batch.set(ref, { ...publicFields(clean), createdAt: serverTimestamp() });
  // No email and no phone, no contact document at all — an empty private row says nothing.
  if (clean.email || clean.phone) {
    const contact = { updatedAt: serverTimestamp() };
    if (clean.email) contact.email = clean.email;
    if (clean.phone) contact.phone = clean.phone;
    batch.set(playerContactDoc(clubId, ref.id), contact);
  }
  return ref.id;
}

/**
 * Save an edit. `previous` is the contact row as the form showed it; only the private
 * fields the admin actually changed are written. Writing all of them would let a form
 * opened from stale (or not-yet-loaded) contacts blank out an address or a phone the
 * admin never touched — the Edit button waits for contacts, and this is the second lock.
 */
async function updatePlayer(clubId, playerId, clean, previous) {
  const batch = writeBatch(db);
  batch.set(playerDoc(clubId, playerId), publicFields(clean), { merge: true });
  const changed = {};
  if (clean.email !== (previous?.email || '')) changed.email = clean.email || deleteField();
  if (clean.phone !== (previous?.phone || '')) changed.phone = clean.phone || deleteField();
  if (Object.keys(changed).length) {
    if (clean.email || clean.phone) {
      // Merged with deleteField rather than overwritten, so a field cleared in the form is
      // really gone and anything else stored on the row later is left alone.
      batch.set(
        playerContactDoc(clubId, playerId),
        { ...changed, updatedAt: serverTimestamp() },
        { merge: true }
      );
    } else {
      // Both cleared: no contact document at all, as when a player is added with none.
      batch.delete(playerContactDoc(clubId, playerId));
    }
  }
  await batch.commit();
}

function PlayerForm({ initial, submitLabel, busy, onSubmit, onCancel }) {
  const [form, setForm] = useState(initial || EMPTY_FORM);
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const problem = validatePlayerInput(form);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    const ok = await onSubmit(normalizePlayerInput(form));
    if (ok && !initial) setForm(EMPTY_FORM);
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={labelClass}>
            Name <span className="text-red-400">*</span>
          </span>
          <input value={form.name} onChange={set('name')} placeholder="Player name" className={inputClass} />
        </label>
        <label className="block">
          <span className={labelClass}>Position</span>
          <select value={form.position} onChange={set('position')} className={inputClass}>
            <option value="">Any</option>
            {POSITIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Email · club only</span>
          <input
            value={form.email}
            onChange={set('email')}
            placeholder="player@example.com"
            inputMode="email"
            autoComplete="off"
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className={labelClass}>Phone · club only</span>
          <input
            value={form.phone}
            onChange={set('phone')}
            placeholder="+1 617 555 0100"
            inputMode="tel"
            autoComplete="off"
            className={inputClass}
          />
        </label>
      </div>
      <label className="flex min-h-[44px] items-center gap-3 text-sm text-slate-200">
        <input
          type="checkbox"
          checked={form.isManager}
          onChange={(e) => setForm((f) => ({ ...f, isManager: e.target.checked }))}
          className="h-5 w-5 accent-amber-500"
        />
        Manager <span className="text-xs text-slate-400">· shown on the public roster</span>
      </label>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={`${primaryButtonClass} flex-1`}>
          {busy ? 'Saving…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={busy} className={`${secondaryButtonClass} flex-1`}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/**
 * Paste "Name, email, phone" lines, see what each will become, then save.
 *
 * The preview is the point: a paste out of a group chat is messy, and saving straight
 * from the textarea would create a player called "Thanks everyone!" with nobody noticing
 * until the roster is public. Rows that fail validation or duplicate an existing name
 * are shown and skipped, never silently dropped or silently saved.
 */
function BulkAdd({ clubId, players, onDone }) {
  const [textValue, setTextValue] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const existingNames = useMemo(
    () => new Set(players.map((p) => String(p.nameLower || p.name || '').trim().toLowerCase())),
    [players]
  );

  const buildPreview = () => {
    const seen = new Set();
    setPreview(
      parseBulkPlayers(textValue).map((row) => {
        const problem = validatePlayerInput(row);
        const key = row.name.toLowerCase();
        // Name-based duplicate check: it is the only identity a pasted line has, and two
        // "Sam Lee"s on one club roster is far more often a re-paste than two people.
        let issue = problem;
        if (!issue && existingNames.has(key)) issue = 'Already on the roster';
        if (!issue && seen.has(key)) issue = 'Listed twice';
        seen.add(key);
        return { ...row, issue };
      })
    );
  };

  const good = (preview || []).filter((r) => !r.issue);

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      for (let i = 0; i < good.length; i += ROWS_PER_BATCH) {
        const batch = writeBatch(db);
        good.slice(i, i + ROWS_PER_BATCH).forEach((row) => addToBatch(batch, clubId, normalizePlayerInput(row)));
        // Sequential on purpose: if a later chunk fails, the earlier ones are already in
        // and the duplicate check on a re-paste will skip them.
        await batch.commit();
      }
      setTextValue('');
      setPreview(null);
      onDone();
    } catch (e) {
      setError(e?.message || 'Could not save those players.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <label className="block">
        <span className={labelClass}>One player per line: Name, email, phone</span>
        <textarea
          value={textValue}
          onChange={(e) => {
            setTextValue(e.target.value);
            setPreview(null);
          }}
          rows={6}
          placeholder={'Priya Rama, priya@example.com, 617-555-0100\nSam Lee, 617-555-0101'}
          className={`${inputClass} py-3 font-mono text-sm`}
        />
      </label>
      {!preview && (
        <button
          type="button"
          onClick={buildPreview}
          disabled={!textValue.trim()}
          className={`${secondaryButtonClass} w-full`}
        >
          Preview
        </button>
      )}
      {preview && (
        <>
          <ul className="divide-y divide-slate-800 rounded-xl border border-slate-700/60">
            {preview.map((row, i) => (
              // Index key: rows have no identity until saved, and the list is rebuilt
              // wholesale on every preview rather than edited in place.
              <li key={i} className="flex items-start gap-3 px-3 py-2 text-sm">
                <span className={row.issue ? 'text-red-400' : 'text-emerald-400'}>{row.issue ? '✕' : '✓'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-white">{row.name || '(no name)'}</span>
                  <span className="block truncate text-xs text-slate-400">
                    {[row.email, row.phone].filter(Boolean).join(' · ') || 'No contact details'}
                  </span>
                  {row.issue && <span className="block text-xs text-red-300">{row.issue} — skipped</span>}
                </span>
              </li>
            ))}
          </ul>
          {error && <p className="text-sm text-red-300">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={busy || !good.length}
              className={`${primaryButtonClass} flex-1`}
            >
              {busy ? 'Saving…' : `Add ${good.length} ${good.length === 1 ? 'player' : 'players'}`}
            </button>
            <button
              type="button"
              onClick={() => setPreview(null)}
              disabled={busy}
              className={`${secondaryButtonClass} flex-1`}
            >
              Back
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The "add players" panel above the roster: closed by default so the roster itself is
 * what an admin sees first, with one-player and bulk-paste modes behind it.
 */
export default function RosterAdminPanel({ clubId, players }) {
  const [mode, setMode] = useState(null); // null | 'one' | 'bulk'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const addOne = async (clean) => {
    setBusy(true);
    setError('');
    try {
      const batch = writeBatch(db);
      addToBatch(batch, clubId, clean);
      await batch.commit();
      return true;
    } catch (e) {
      setError(e?.message || 'Could not add that player.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tab = (value, label) => (
    <button
      type="button"
      onClick={() => setMode(mode === value ? null : value)}
      aria-pressed={mode === value}
      className={
        mode === value
          ? 'min-h-[44px] flex-1 rounded-xl bg-amber-500 px-4 text-sm font-bold text-slate-900'
          : 'min-h-[44px] flex-1 rounded-xl border border-slate-600 bg-slate-800/80 px-4 text-sm font-semibold text-white hover:bg-slate-700'
      }
    >
      {label}
    </button>
  );

  return (
    <section className={cardQuiet}>
      <div className="flex gap-2">
        {tab('one', '+ Add player')}
        {tab('bulk', 'Bulk paste')}
      </div>
      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
      {mode === 'one' && (
        <div className="mt-4">
          <PlayerForm submitLabel="Add player" busy={busy} onSubmit={addOne} />
        </div>
      )}
      {mode === 'bulk' && (
        <div className="mt-4">
          <BulkAdd clubId={clubId} players={players} onDone={() => setMode(null)} />
        </div>
      )}
    </section>
  );
}

/**
 * Per-player admin actions: Edit (in a dialog, so it works the same from a mobile row
 * and a desktop table cell), toggle Manager, Remove.
 */
export function PlayerAdminActions({ clubId, player, contact, contactsLoaded }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e?.message || 'That did not save.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggleManager = () =>
    run(async () => {
      const batch = writeBatch(db);
      batch.set(
        playerDoc(clubId, player.id),
        { isManager: !player.isManager, updatedAt: serverTimestamp() },
        { merge: true }
      );
      await batch.commit();
    });

  /**
   * Out of the club entirely, contact row included. Tournament rosters that still list
   * the id are left alone — rosterForTeam already skips ids with no player document — and
   * past RSVPs stay, since they are history rather than membership.
   */
  const remove = async () => {
    const ok = await run(async () => {
      const batch = writeBatch(db);
      batch.delete(playerDoc(clubId, player.id));
      batch.delete(playerContactDoc(clubId, player.id));
      await batch.commit();
    });
    if (ok) setConfirming(false);
  };

  const save = async (clean) => {
    const ok = await run(() => updatePlayer(clubId, player.id, clean, contact));
    if (ok) setEditing(false);
    return ok;
  };

  const linkClass = `${ghostButtonClass} px-2 text-xs`;

  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={busy || !contactsLoaded}
          onClick={() => setEditing(true)}
          className={linkClass}
        >
          Edit
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={toggleManager}
          aria-pressed={!!player.isManager}
          className={`${linkClass} ${player.isManager ? 'text-amber-300' : ''}`}
        >
          {player.isManager ? 'Manager ✓' : 'Make manager'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(true)}
          className={`${linkClass} text-red-300 hover:text-red-200`}
        >
          Remove
        </button>
      </div>
      {error && !editing && <p className="text-xs text-red-300">{error}</p>}

      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit ${player.name}`}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) setEditing(false);
          }}
        >
          <div className="w-full max-w-lg rounded-t-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-xl sm:rounded-2xl">
            <h3 className="mb-4 text-lg font-bold text-white">Edit player</h3>
            <PlayerForm
              initial={{
                name: player.name || '',
                position: player.position || '',
                email: contact?.email || '',
                phone: contact?.phone || '',
                isManager: !!player.isManager,
              }}
              submitLabel="Save"
              busy={busy}
              onSubmit={save}
              onCancel={() => setEditing(false)}
            />
            {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        title={`Remove ${player.name}?`}
        confirmLabel="Remove"
        busy={busy}
        onConfirm={remove}
        onCancel={() => setConfirming(false)}
      >
        <p>
          They come off the club roster and their contact details are deleted. Past
          tournament rosters and session RSVPs are not changed.
        </p>
      </ConfirmDialog>
    </>
  );
}
