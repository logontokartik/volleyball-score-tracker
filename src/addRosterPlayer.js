// src/addRosterPlayer.js
//
// The writes that put a new player on a club roster, shared by the Roster tab
// (RosterAdmin) and the sessions editor's "add a spare" search (AdminSessionsEditor).
// One code path on purpose: the public/private split and the profile-link shape are the
// security model (see firestore.rules and the RosterAdmin header), and two copies of them
// would drift the first time either screen changed.
//
// `extra` carries the few public fields a caller adds on top — today only
// `{ isSpare: true }` from the sessions editor. A Roster-tab add passes nothing and stays
// a regular: "club spare" is a deliberate choice made in the edit form, not a default.
import { doc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { playerContactDoc, playersCol } from './clubPaths';
import { playerFromProfile } from './playerUtils';

/** The public (spectator-visible) fields of a normalised player, as written to `players/{id}`. */
export function publicFields(clean) {
  return {
    name: clean.name,
    nameLower: clean.nameLower,
    position: clean.position,
    isManager: clean.isManager,
    updatedAt: serverTimestamp(),
  };
}

/** Add a new player (and contact row, if there is anything private to store) to a batch. */
export function addToBatch(batch, clubId, clean, extra = {}) {
  const ref = doc(playersCol(clubId));
  batch.set(ref, { ...publicFields(clean), ...extra, createdAt: serverTimestamp() });
  // No email and no phone, no contact document at all — an empty private row says nothing.
  if (clean.email || clean.phone) {
    const contact = { updatedAt: serverTimestamp() };
    if (clean.email) contact.email = clean.email;
    if (clean.phone) contact.phone = clean.phone;
    batch.set(playerContactDoc(clubId, ref.id), contact);
  }
  return ref.id;
}

/** Add one typed-in player (public doc + contact row, one batch). Resolves to the new id. */
export async function addPlayer(clubId, clean, extra = {}) {
  const batch = writeBatch(db);
  const id = addToBatch(batch, clubId, clean, extra);
  await batch.commit();
  return id;
}

/**
 * Add a player picked from a public VolleyScores profile: linked to the account from the
 * start (`uid`) and with NO contact row, because the club never learns the account's
 * email — the server reads it when it has to send mail. Resolves to the new id. Follow
 * with `notifyAdded` (decided 2026-12-21: add now and notify, rather than invite-and-wait).
 */
export async function addPlayerFromProfile(clubId, profile, extra = {}) {
  const ref = doc(playersCol(clubId));
  await setDoc(ref, {
    ...playerFromProfile(profile),
    ...extra,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

/**
 * Tell the person they were added, server-side (the club never sees their address).
 * Resolves to '' on success or to the reason it did not go out — never throws, because
 * the add has already happened and stands either way.
 */
export async function notifyAdded(user, clubId, playerId) {
  try {
    const res = await fetch('/api/notify-added', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await user.getIdToken()}`,
      },
      body: JSON.stringify({ club: clubId, playerId }),
    });
    if (res.ok) return '';
    const body = await res.json().catch(() => ({}));
    return body.error || 'the email service did not answer';
  } catch {
    return 'no connection';
  }
}
