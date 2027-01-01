import {
  dueForReminder,
  formatWhen,
  groupText,
  promotionEmail,
  reminderDueAt,
  reminderEmail,
  reminderText,
  smsUrl,
  spareAskEmail,
  spareGroupText,
  spareHeadline,
  spareText,
  whatsappUrl,
} from './reminderMessages';

// Tue Dec 22 2026, 7:15 PM in New York (EST, UTC-5).
const START = new Date('2026-12-23T00:15:00Z');
const HOUR = 60 * 60 * 1000;
const LINK = 'https://volleyscores.app/c/westford/r/abc123';

const session = (over = {}) => ({
  type: 'scrimmage',
  title: '',
  startsAt: START,
  location: 'Westford HS',
  status: 'scheduled',
  remindedAt: null,
  reminderHours: 24,
  ...over,
});

describe('formatWhen', () => {
  it('formats in the given zone, not the host zone', () => {
    expect(formatWhen(START, 'America/New_York')).toBe('Tue Dec 22 at 7:15 PM');
    expect(formatWhen(START, 'America/Los_Angeles')).toBe('Tue Dec 22 at 4:15 PM');
    expect(formatWhen(START, 'Europe/London')).toBe('Wed Dec 23 at 12:15 AM');
  });
  it('defaults to New York and accepts Timestamp-likes', () => {
    expect(formatWhen({ toDate: () => START })).toBe('Tue Dec 22 at 7:15 PM');
  });
  it('is empty for a missing date', () => {
    expect(formatWhen(null)).toBe('');
  });
});

describe('reminderText', () => {
  it('greets by first name and carries the link', () => {
    const text = reminderText({ playerName: 'Priya Shah', session: session(), link: LINK });
    expect(text).toBe(
      `Hi Priya — Scrimmage, Tue Dec 22 at 7:15 PM (Westford HS). Are you in? Tap to answer: ${LINK}`
    );
  });
  it('uses a custom title, omits a missing location, and signs with the club', () => {
    const text = reminderText({
      clubName: 'Westford VB',
      playerName: '',
      session: session({ title: 'Tuesday Run', location: '' }),
      link: LINK,
    });
    expect(text).toBe(
      `Hi there — Tuesday Run, Tue Dec 22 at 7:15 PM. Are you in? Tap to answer: ${LINK}\n— Westford VB`
    );
  });
  it('honours the timezone', () => {
    const text = reminderText({ playerName: 'A', session: session(), link: LINK, timeZone: 'America/Chicago' });
    expect(text).toContain('6:15 PM');
  });
});

describe('groupText', () => {
  it('links the public session page, not a personal link', () => {
    const url = 'https://volleyscores.app/c/westford/s/s1';
    const text = groupText({ clubName: 'Westford VB', session: session(), sessionUrl: url });
    expect(text.startsWith('Westford VB: Scrimmage, Tue Dec 22 at 7:15 PM (Westford HS).')).toBe(true);
    expect(text).toContain(url);
    expect(text).not.toContain('/r/');
  });
});

describe('reminderEmail', () => {
  it('asks an unanswered player', () => {
    const { subject, html, text } = reminderEmail({
      clubName: 'Westford VB',
      playerName: 'Priya Shah',
      session: session(),
      link: LINK,
    });
    expect(subject).toBe('Are you in? Scrimmage, Tue Dec 22 at 7:15 PM');
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain('Answer In or Out');
    expect(text).toContain(`Answer In or Out: ${LINK}`);
    expect(text).toContain('Hi Priya,');
  });
  it('reminds an answered player what they said', () => {
    const { subject, html } = reminderEmail({
      playerName: 'Priya',
      session: session(),
      link: LINK,
      alreadyAnswered: 'in',
    });
    expect(subject).toBe('Reminder: Scrimmage, Tue Dec 22 at 7:15 PM — you said In');
    expect(html).toContain('Change my answer');
  });
  it('escapes everything user-controlled in the html', () => {
    const { html } = reminderEmail({
      clubName: '<b>Club</b>',
      playerName: '<script>x</script>',
      session: session({ title: 'A & "B"', location: '<img src=x>' }),
      link: 'https://x.test/?a="b"',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>Club');
    expect(html).toContain('A &amp; &quot;B&quot;');
    expect(html).toContain('href="https://x.test/?a=&quot;b&quot;"');
  });
});

describe('spareHeadline', () => {
  it('counts open spots, singular and plural', () => {
    expect(spareHeadline({ needed: 12, short: 3 })).toBe('3 spots open');
    expect(spareHeadline({ needed: 12, short: 1 })).toBe('1 spot open');
  });
  it('says full once the cap is reached', () => {
    expect(spareHeadline({ needed: 12, short: 0 })).toBe('Session full — spares who say In go on the waitlist');
  });
  it('has no-cap wording without playersNeeded', () => {
    expect(spareHeadline({ needed: 0, short: 0 })).toBe('No player cap — every spare who says In plays');
    expect(spareHeadline(null)).toBe('No player cap — every spare who says In plays');
  });
});

describe('spareText', () => {
  it('offers the spot with the personal link', () => {
    const text = spareText({ clubName: 'Westford VB', playerName: 'Sid Rao', session: session(), link: LINK });
    expect(text).toBe(
      `Hi Sid — a spot may be open at Scrimmage, Tue Dec 22 at 7:15 PM (Westford HS). Tap In to claim it: ${LINK}\n— Westford VB`
    );
  });
  it('is honest about the waitlist when full', () => {
    const text = spareText({ playerName: 'Sid', session: session(), link: LINK, full: true });
    expect(text).toContain('is full right now');
    expect(text).toContain('waitlist');
    expect(text).toContain(LINK);
    expect(text).not.toContain('claim it');
  });
});

describe('spareGroupText', () => {
  const url = 'https://volleyscores.app/c/westford/s/s1';
  it('names the open spots and links only the public page', () => {
    const text = spareGroupText({ clubName: 'Westford VB', session: session(), sessionUrl: url, lineup: { needed: 12, short: 2 } });
    expect(text.startsWith('Westford VB: Scrimmage, Tue Dec 22 at 7:15 PM (Westford HS). 2 spots open for spares.')).toBe(true);
    expect(text).toContain(url);
    expect(text).not.toContain('/r/');
  });
  it('covers full and uncapped sessions', () => {
    expect(spareGroupText({ session: session(), sessionUrl: url, lineup: { needed: 12, short: 0 } })).toContain('go on the waitlist');
    expect(spareGroupText({ session: session(), sessionUrl: url, lineup: { needed: 0, short: 0 } })).toContain('Spares welcome.');
  });
});

describe('spareAskEmail', () => {
  it('says a spot may be open and carries the link', () => {
    const { subject, html, text } = spareAskEmail({
      clubName: 'Westford VB',
      playerName: 'Sid Rao',
      session: session(),
      link: LINK,
    });
    expect(subject).toBe('A spot may be open: Scrimmage, Tue Dec 22 at 7:15 PM');
    expect(text).toContain('A spot may be open at Scrimmage, Tue Dec 22 at 7:15 PM — tap In to claim it.');
    expect(text).toContain(`Answer In or Out: ${LINK}`);
    expect(text).not.toContain('waitlist');
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain('Hi Sid, a spot may be open');
  });
  it('explains the waitlist on a capped session', () => {
    const { text } = spareAskEmail({ playerName: 'Sid', session: session({ playersNeeded: 12 }), link: LINK });
    expect(text).toContain('waitlist');
  });
  it('escapes the html', () => {
    const { html } = spareAskEmail({ playerName: '<script>x</script>', session: session({ title: '<b>T</b>' }), link: LINK });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>T');
  });
});

describe('promotionEmail', () => {
  it('tells the spare they are in and how to drop out', () => {
    const { subject, html, text } = promotionEmail({
      clubName: 'Westford VB',
      playerName: 'Sid Rao',
      session: session({ title: 'Tuesday Run' }),
      link: LINK,
    });
    expect(subject).toBe("A spot opened — you're in for Tuesday Run, Tue Dec 22 at 7:15 PM");
    expect(text).toContain("A spot opened — you're in for Tuesday Run, Tue Dec 22 at 7:15 PM.");
    expect(text).toContain(`Change my answer: ${LINK}`);
    expect(text).toContain('— Westford VB');
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain("Hi Sid, you're in");
  });
  it('escapes the html', () => {
    const { html } = promotionEmail({ clubName: '<i>C</i>', playerName: 'A', session: session(), link: LINK });
    expect(html).not.toContain('<i>C');
  });
});

describe('whatsappUrl / smsUrl', () => {
  it('strips a phone to digits for wa.me and encodes the text', () => {
    expect(whatsappUrl('+1 (978) 555-0100', 'Hi & bye')).toBe('https://wa.me/19785550100?text=Hi%20%26%20bye');
  });
  it('opens the picker with no phone', () => {
    expect(whatsappUrl(null, 'x')).toBe('https://wa.me/?text=x');
  });
  it('uses the ?&body= form and keeps a leading +', () => {
    expect(smsUrl('+1 978-555-0100', 'Hi\nthere')).toBe('sms:+19785550100?&body=Hi%0Athere');
  });
});

describe('dueForReminder', () => {
  it('is due inside the window and not before or after', () => {
    expect(dueForReminder(session(), new Date(START - 24 * HOUR))).toBe(true);
    expect(dueForReminder(session(), new Date(START - 1))).toBe(true);
    expect(dueForReminder(session(), new Date(START - 24 * HOUR - 1))).toBe(false);
    expect(dueForReminder(session(), START)).toBe(false);
  });
  it('uses the session reminderHours, defaulting to 24 for 0 or missing', () => {
    expect(dueForReminder(session({ reminderHours: 2 }), new Date(START - 3 * HOUR))).toBe(false);
    expect(dueForReminder(session({ reminderHours: 2 }), new Date(START - 2 * HOUR))).toBe(true);
    expect(dueForReminder(session({ reminderHours: 0 }), new Date(START - 23 * HOUR))).toBe(true);
    expect(dueForReminder(session({ reminderHours: undefined }), new Date(START - 25 * HOUR))).toBe(false);
  });
  it('skips cancelled and already-reminded sessions', () => {
    const now = new Date(START - HOUR);
    expect(dueForReminder(session({ status: 'cancelled' }), now)).toBe(false);
    expect(dueForReminder(session({ remindedAt: { toDate: () => now } }), now)).toBe(false);
  });
  it('accepts Timestamp-like startsAt', () => {
    expect(dueForReminder(session({ startsAt: { toDate: () => START } }), new Date(START - HOUR))).toBe(true);
  });
});

describe('reminderDueAt', () => {
  it('is startsAt minus reminderHours', () => {
    expect(reminderDueAt(session({ reminderHours: 6 })).getTime()).toBe(START - 6 * HOUR);
  });
});
