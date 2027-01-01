import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { onSnapshot } from 'firebase/firestore';
import { rsvpsCol } from './clubPaths';
import { useSessionRsvpsState } from './useClubSessions';

jest.mock('firebase/firestore', () => ({
  limit: jest.fn(),
  onSnapshot: jest.fn(),
  orderBy: jest.fn(),
  query: jest.fn(),
  Timestamp: {},
  where: jest.fn(),
}));
jest.mock('./clubPaths', () => ({
  playersCol: jest.fn(),
  rsvpsCol: jest.fn(),
  seriesCol: jest.fn(),
  sessionDoc: jest.fn(),
  sessionsCol: jest.fn(),
}));

global.IS_REACT_ACT_ENVIRONMENT = true;

// My sessions stamps a capped spare's In as waitlisted or not from everyone else's
// answers, so it must be able to tell "not loaded yet" from "no answers".
describe('useSessionRsvpsState', () => {
  let container;
  let root;
  let latest;
  const listeners = new Map();

  function Probe({ clubId, sessionId }) {
    latest = useSessionRsvpsState(clubId, sessionId);
    return null;
  }
  const render = (props) => act(() => root.render(<Probe {...props} />));
  const snapshot = (path, docs) =>
    act(() => listeners.get(path)({ docs: docs.map((d) => ({ id: d.id, data: () => d })) }));

  // CRA's jest config resets mock implementations before each test.
  beforeEach(() => {
    listeners.clear();
    rsvpsCol.mockImplementation((clubId, sessionId) => `${clubId}/${sessionId}`);
    onSnapshot.mockImplementation((path, next) => {
      listeners.set(path, next);
      return () => {};
    });
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));

  test('loading until the first snapshot, then the answers', () => {
    render({ clubId: 'c', sessionId: 's1' });
    expect(latest).toEqual({ rsvps: [], loading: true });
    snapshot('c/s1', [{ id: 'p1', status: 'in' }]);
    expect(latest).toEqual({ rsvps: [{ id: 'p1', status: 'in' }], loading: false });
  });

  test('no session asked for: not loading', () => {
    render({ clubId: 'c', sessionId: null });
    expect(latest).toEqual({ rsvps: [], loading: false });
  });

  test('switching sessions reads as loading again, not the old answers', () => {
    render({ clubId: 'c', sessionId: 's1' });
    snapshot('c/s1', [{ id: 'p1', status: 'in' }]);
    render({ clubId: 'c', sessionId: 's2' });
    expect(latest).toEqual({ rsvps: [], loading: true });
  });
});
