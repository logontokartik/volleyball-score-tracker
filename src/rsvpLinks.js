// src/rsvpLinks.js
//
// Personal RSVP magic links, admin side: mint one per player on demand, list them live,
// and turn one into a shareable URL. Resolving a token is server-only (/api/rsvp); the
// rules let only a club admin read this collection at all.
import { useEffect, useState } from 'react';
import { getDocs, limit, onSnapshot, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { rsvpTokenDoc, rsvpTokensCol } from './clubPaths';
import { newConsentToken } from './waiver';
import { rsvpPath } from './rsvpPaths';

/**
 * The player's existing token, or a freshly minted one.
 *
 * Lazy rather than created with the player: most links are only ever needed when an
 * admin first shares or emails one, and a token that was never sent is just one more
 * credential lying around. Reusing the existing token keeps every link a player has ever
 * been sent working. Two admins racing here can mint two tokens for one player; both are
 * valid for the same person, so that is harmless and not worth a transaction.
 */
export async function ensureRsvpToken(clubId, playerId) {
  const existing = await getDocs(
    query(rsvpTokensCol(clubId), where('playerId', '==', playerId), limit(1))
  );
  if (!existing.empty) return existing.docs[0].id;
  const token = newConsentToken();
  await setDoc(rsvpTokenDoc(clubId, token), { playerId, createdAt: serverTimestamp() });
  return token;
}

export function rsvpLinkUrl(slug, token) {
  return `${window.location.origin}${rsvpPath(slug, token)}`;
}

/**
 * Live Map playerId -> token, for admins building share buttons. `enabled` must be false
 * for everyone else: the read is denied by the rules and would only log an error.
 */
export function useRsvpTokens(clubId, enabled) {
  const [tokens, setTokens] = useState(() => new Map());

  useEffect(() => {
    if (!clubId || !enabled) {
      setTokens(new Map());
      return undefined;
    }
    return onSnapshot(
      rsvpTokensCol(clubId),
      (snap) => {
        const next = new Map();
        snap.docs.forEach((d) => {
          const playerId = d.data()?.playerId;
          // First one wins so a racing duplicate never flips which link is shown.
          if (playerId && !next.has(playerId)) next.set(playerId, d.id);
        });
        setTokens(next);
      },
      () => setTokens(new Map())
    );
  }, [clubId, enabled]);

  return tokens;
}
