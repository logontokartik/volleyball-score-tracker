import { rsvpPath } from './rsvpPaths';
import {
  maskToken,
  parseClubRef,
  parseRsvpLookup,
  parseRsvpRequest,
} from './rsvpValidation';
import {
  applyMyStatus,
  capHint,
  formatSessionWhen,
  playedSession,
  sideFor,
  spareStatusLine,
} from './rsvpHelpers';

const TOKEN = 'a'.repeat(48);

describe('rsvpPath', () => {
  it('builds the in-app link path', () => {
    expect(rsvpPath('south-shore', TOKEN)).toBe(`/c/south-shore/r/${TOKEN}`);
  });
  it('encodes anything that would break the path', () => {
    expect(rsvpPath('a/b', 'x y')).toBe('/c/a%2Fb/r/x%20y');
  });
});

describe('parseClubRef', () => {
  it('accepts ids and slugs', () => {
    expect(parseClubRef('abcDEF_12-3')).toBe('abcDEF_12-3');
    expect(parseClubRef('  south-shore ')).toBe('south-shore');
  });
  it('rejects path tricks and non-strings', () => {
    expect(parseClubRef('a/b')).toBeNull();
    expect(parseClubRef('..')).toBeNull();
    expect(parseClubRef('')).toBeNull();
    expect(parseClubRef(42)).toBeNull();
    expect(parseClubRef('x'.repeat(129))).toBeNull();
  });
});

describe('parseRsvpLookup', () => {
  it('accepts a real newConsentToken-shaped token', () => {
    expect(parseRsvpLookup({ club: 'c1', token: TOKEN })).toEqual({ club: 'c1', token: TOKEN });
  });
  it('rejects short or odd tokens', () => {
    expect(parseRsvpLookup({ club: 'c1', token: 'abc' }).error).toBeTruthy();
    expect(parseRsvpLookup({ club: 'c1', token: `${TOKEN}/x` }).error).toBeTruthy();
    expect(parseRsvpLookup({ club: 'c1' }).error).toBeTruthy();
  });
  it('rejects a bad club before looking at the token', () => {
    expect(parseRsvpLookup({ club: 'a/b', token: TOKEN })).toEqual({ error: 'Invalid club.' });
  });
});

describe('parseRsvpRequest', () => {
  const good = { action: 'answer', club: 'c1', token: TOKEN, sessionId: 'ser1_20261222', status: 'in' };
  it('accepts a lookup, keeping only club and token', () => {
    expect(parseRsvpRequest({ action: 'lookup', club: 'c1', token: TOKEN, sessionId: 'x' })).toEqual({
      action: 'lookup',
      club: 'c1',
      token: TOKEN,
    });
  });
  it('validates the token on a lookup too', () => {
    expect(parseRsvpRequest({ action: 'lookup', club: 'c1', token: 'abc' }).error).toBeTruthy();
  });
  it('accepts a well-formed answer', () => {
    expect(parseRsvpRequest(good)).toEqual(good);
  });
  it('rejects a missing or unknown action', () => {
    const { action, ...noAction } = good;
    expect(parseRsvpRequest(noAction).error).toBe('Unknown action.');
    expect(parseRsvpRequest({ ...good, action: 'delete' }).error).toBe('Unknown action.');
  });
  it('rejects statuses other than in/out', () => {
    expect(parseRsvpRequest({ ...good, status: 'maybe' }).error).toMatch(/in.*out/);
    expect(parseRsvpRequest({ ...good, status: undefined }).error).toBeTruthy();
  });
  it('rejects bad session ids and bodies', () => {
    expect(parseRsvpRequest({ ...good, sessionId: 'a/b' }).error).toBe('Invalid session.');
    expect(parseRsvpRequest(null).error).toBeTruthy();
    expect(parseRsvpRequest([good]).error).toBeTruthy();
  });
});

describe('maskToken', () => {
  it('never returns the whole token', () => {
    expect(maskToken(TOKEN)).toBe('aaaaaa…');
    expect(maskToken('')).toBe('');
  });
});

describe('formatSessionWhen', () => {
  it('formats weekday, date and time', () => {
    const d = new Date(2026, 11, 22, 19, 15);
    expect(formatSessionWhen(d, 'en-US')).toBe('Tue, Dec 22 · 7:15 PM');
  });
  it('returns empty for unusable dates', () => {
    expect(formatSessionWhen(null)).toBe('');
    expect(formatSessionWhen(new Date('nope'))).toBe('');
  });
});

describe('sideFor / playedSession', () => {
  const s = { status: 'scheduled', lightPlayerIds: ['p1'], darkPlayerIds: ['p2'] };
  it('finds the side', () => {
    expect(sideFor(s, 'p1')).toBe('light');
    expect(sideFor(s, 'p2')).toBe('dark');
    expect(sideFor(s, 'p3')).toBeNull();
  });
  it('counts In or a team assignment, never a cancelled session', () => {
    expect(playedSession(s, 'p3', 'in')).toBe(true);
    expect(playedSession(s, 'p1', 'out')).toBe(true);
    expect(playedSession(s, 'p3', 'out')).toBe(false);
    expect(playedSession({ ...s, status: 'cancelled' }, 'p1', 'in')).toBe(false);
  });
});

describe('applyMyStatus', () => {
  const sessions = [
    { id: 'a', myStatus: null, counts: { in: 2, out: 1 } },
    { id: 'b', myStatus: 'in', counts: { in: 3, out: 0 } },
  ];
  it('adds a first answer', () => {
    expect(applyMyStatus(sessions, 'a', 'in')[0]).toEqual({
      id: 'a',
      myStatus: 'in',
      counts: { in: 3, out: 1 },
    });
  });
  it('moves a changed answer between counts', () => {
    expect(applyMyStatus(sessions, 'b', 'out')[1].counts).toEqual({ in: 2, out: 1 });
  });
  it('reverts to no answer (rollback path)', () => {
    expect(applyMyStatus(sessions, 'b', null)[1]).toEqual({
      id: 'b',
      myStatus: null,
      counts: { in: 2, out: 0 },
    });
  });
  it('leaves other sessions and same-status taps untouched', () => {
    const next = applyMyStatus(sessions, 'b', 'in');
    expect(next[0]).toBe(sessions[0]);
    expect(next[1]).toBe(sessions[1]);
  });
});

describe('capHint', () => {
  it('is null with no cap', () => {
    expect(capHint({ needed: 0, short: 0 })).toBeNull();
    expect(capHint()).toBeNull();
  });
  it('says how many short, or Full, with the waitlist when there is one', () => {
    expect(capHint({ needed: 12, short: 3 })).toEqual({ text: '3 short', full: false });
    expect(capHint({ needed: 12, short: 0 })).toEqual({ text: 'Full', full: true });
    expect(capHint({ needed: 12, short: 0, waitlist: 2 })).toEqual({ text: 'Full · 2 on the waitlist', full: true });
  });
});

describe('spareStatusLine', () => {
  it('says nothing to regulars', () => {
    expect(spareStatusLine({ isSpare: false, status: 'in', lineup: 'in' })).toBeNull();
  });
  it('tells a spare where they stand', () => {
    expect(spareStatusLine({ isSpare: true, status: null })).toBe("You're a spare: tap In if you can play.");
    expect(spareStatusLine({ isSpare: true, status: 'in', lineup: 'in' })).toBe("You're in.");
    expect(spareStatusLine({ isSpare: true, status: 'in', lineup: 'waitlist', waitlistPosition: 2 })).toBe(
      "You're #2 on the waitlist — we'll email you if a spot opens."
    );
    expect(spareStatusLine({ isSpare: true, status: 'in', lineup: null })).toBe(
      "Spare: we'll email you if a spot opens."
    );
    expect(spareStatusLine({ isSpare: true, status: 'out', lineup: 'out' })).toBe("You're a spare.");
  });
});
