import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ComponentProps } from 'react';
import type { ResponseMap } from '../components/ResponseMap';
import { Entry, Room } from './Incidents';

const feed = vi.hoisted(() => {
  const handlers = new Map<string, (value?: unknown) => void>();
  return {
    active: false,
    volatile: { emit: vi.fn() },
    connected: true,
    on: (event: string, handler: (value?: unknown) => void) => handlers.set(event, handler),
    send: (event: string, value?: unknown) => handlers.get(event)?.(value),
    removeAllListeners: () => handlers.clear(),
    timeout: () => ({ emitWithAck: feed.submit }),
    submit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
});
vi.mock('socket.io-client', () => ({ io: () => feed }));
vi.mock('../components/ResponseMap', () => ({
  ResponseMap: ({ markers, onMove, moving, draft, annotations }: ComponentProps<typeof ResponseMap>) =>
    <div data-testid="map">{markers.map(m => m.label).join(', ')}
      {annotations.map(a => <span key={a.id}>{a.label}</span>)}
      <button disabled={!moving} onClick={() => onMove({ latitude: 18 + (draft?.points.length ?? 0), longitude: 73 })}>
        Pick position
      </button>
    </div>,
}));

const invitation = 'f'.repeat(64);
function openEntry(url: string, owner: boolean) {
  const fetch = vi.fn()
    .mockImplementation(async () => Response.json({
      incident: { id: 'abc', name: 'Warehouse', ownerId: 'a', startedAt: Date.now() },
      selfId: owner ? 'a' : 'b', invitation: owner ? invitation : undefined,
      participants: [{ id: 'a', name: 'Alex', leftAt: null }, { id: 'b', name: 'Sam', leftAt: null }],
    }));
  if (!sessionStorage.getItem('incident:abc')) fetch.mockResolvedValueOnce(Response.json({ id: 'abc' }));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={[url]} future={{v7_startTransition: true, v7_relativeSplatPath: true}}>
    <Routes>
      <Route path="/" element={<Entry/>}/>
      <Route path="/join/:id" element={<Entry/>}/>
      <Route path="/room/:id" element={<Room/>}/>
    </Routes>
  </MemoryRouter>);
  return fetch;
}

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

it('creates a room, disables duplicate submissions and shows the owner invitation', async () => {
  openEntry('/', true);
  fireEvent.change(screen.getByLabelText('Incident name'), { target: { value: 'Warehouse' } });
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Alex' } });
  const button = screen.getByRole('button', { name: 'Create incident' });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByLabelText('Invite your team')).toHaveValue(location.origin + '/join/abc#' + invitation);
  expect(screen.getByText('End incident')).toBeVisible();
});

it('takes guest access from the fragment and omits owner controls', async () => {
  const fetch = openEntry('/join/abc#' + invitation, false);
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Sam' } });
  fireEvent.click(screen.getByRole('button', { name: 'Join incident' }));
  expect(await screen.findByText('Sam (you)')).toBeVisible();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ name: 'Sam', invitation });
  expect(screen.queryByText('End incident')).toBeNull();
  expect(screen.getByText('Leave room')).toBeVisible();
});

it('keeps an existing session when the same tab opens its invitation again', async () => {
  sessionStorage.setItem('incident:abc', 'a'.repeat(64));
  const fetch = openEntry('/join/abc#' + invitation, true);
  expect(await screen.findByText('Alex (you)')).toBeVisible();
  expect(fetch.mock.calls[0][0]).toMatch(/incidents\/abc$/);
  expect(fetch.mock.calls[0][1].method).toBe('GET');
});


it('marks positions as historical while offline, retries a server kick and replaces the snapshot', async () => {
  sessionStorage.setItem('incident:abc', 'a'.repeat(64));
  openEntry('/room/abc', true);
  await screen.findByText('Alex (you)');
  const roster = [{ id: 'a', name: 'Alex', leftAt: null, online: true,
    location: { latitude: 18, longitude: 73, recordedAt: Date.now() } }];
  act(() => feed.send('roster', roster));
  const map = await screen.findByTestId('map');
  expect(screen.getByText('Move my pin')).toBeEnabled();
  expect(map).toHaveTextContent('Alex');
  vi.useFakeTimers();
  try {
    feed.connect.mockClear();
    act(() => feed.send('disconnect', 'io server disconnect'));
    expect(map).toHaveTextContent('Last known');
    expect(screen.getByText('Move my pin')).toBeDisabled();
    act(() => vi.advanceTimersByTime(1500));
    expect(feed.connect).toHaveBeenCalledTimes(1);
    act(() => feed.send('roster', [...roster, { id: 'b', name: 'Sam', leftAt: null, online: false }]));
    expect(screen.getByText('Sam')).toBeVisible();
    expect(screen.getByText('Disconnected')).toBeVisible();
    expect(map).not.toHaveTextContent('Last known');
    act(() => feed.send('revoked', 'ended'));
    expect(screen.getByText('Incident ended')).toBeVisible();
    expect(screen.queryByTestId('map')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});


it('keeps drafts private, supports undo, and waits for a server snapshot before displaying a shared pin', async () => {
  sessionStorage.setItem('incident:abc', 'a'.repeat(64));
  openEntry('/room/abc', true);
  await screen.findByText('Alex (you)');
  act(() => feed.send('roster', [{ id: 'a', name: 'Alex', online: true, leftAt: null }]));
  fireEvent.click(screen.getByText('Pin'));
  fireEvent.change(screen.getByLabelText('Map label'), { target: { value: 'Gate' } });
  expect(screen.getByText('Share on map')).toBeDisabled();
  const pick = await screen.findByText('Pick position');
  fireEvent.click(pick);
  fireEvent.click(screen.getByText('Undo'));
  expect(screen.getByText('Share on map')).toBeDisabled();
  fireEvent.click(pick);
  expect(feed.submit).not.toHaveBeenCalled();
  feed.submit.mockResolvedValueOnce({ ok: true });
  fireEvent.click(screen.getByText('Share on map'));
  await screen.findByText('Pin');
  const [event, change] = feed.submit.mock.calls[0];
  expect(event).toBe('annotate');
  expect(change.shape).toEqual({ kind: 'pin', label: 'Gate', points: [{ latitude: 18, longitude: 73 }] });
  expect(screen.getByTestId('map')).not.toHaveTextContent('Gate');
  act(() => feed.send('annotations', [{ ...change.shape, id: change.id, creatorId: 'a', version: 1 }]));
  expect(screen.getByTestId('map')).toHaveTextContent('Gate');
  fireEvent.click(screen.getByText('Remove'));
  expect(feed.submit).toHaveBeenCalledTimes(1);
  feed.submit.mockResolvedValueOnce({ ok: true });
  fireEvent.click(screen.getByText('Remove for everyone'));
  expect(feed.submit).toHaveBeenLastCalledWith('annotate', { id: change.id, version: 1, shape: null });
  await act(async () => feed.send('annotations', []));
  expect(screen.getByTestId('map')).not.toHaveTextContent('Gate');
});

it('keeps a private draft after a timeout, reuses its key and merges HTTP and live delivery', async () => {
  sessionStorage.setItem('incident:abc', 'a'.repeat(64));
  const fetch = openEntry('/room/abc', true);
  await screen.findByText('Alex (you)');
  act(() => feed.send('roster', [
    { id: 'a', name: 'Alex', leftAt: null, online: true },
    { id: 'b', name: 'Sam', leftAt: null, online: false },
  ]));
  fireEvent.click(screen.getByRole('button', { name: 'Chat', expanded: false }));
  fireEvent.change(screen.getByLabelText('Send to'), { target: { value: 'selected' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Check gate' } });
  expect(screen.getByText('Send privately')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /Sam/ }));
  fireEvent.change(screen.getByLabelText('Link location'), { target: { value: 'location' } });
  fetch.mockRejectedValueOnce(new Error('timeout'));
  fireEvent.click(screen.getByText('Send privately'));
  await screen.findByText(/Send unconfirmed/);
  const draft = JSON.parse(fetch.mock.calls.at(-1)![1].body);
  expect(draft).toMatchObject({ recipients: ['b'], context: { kind: 'location' }, emergency: false });
  const sent = { sequence: 5, sentAt: Date.now(), senderId: 'a', public: false, recipients: ['b'],
    text: draft.text, emergency: false, acknowledgements: [] };
  fetch.mockResolvedValueOnce(Response.json(sent));
  fireEvent.click(screen.getByText('Send privately'));
  await screen.findByText('Acknowledged 0/1');
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body)).toEqual(draft);
  act(() => feed.send('chat:message', sent));
  expect(screen.getAllByText('Check gate')).toHaveLength(1);
  expect(screen.getByLabelText('Message')).toHaveValue('');
});

it('highlights an emergency outside chat until the acknowledgement is confirmed', async () => {
  sessionStorage.setItem('incident:abc', 'b'.repeat(64));
  const fetch = openEntry('/room/abc', false);
  await screen.findByText('Sam (you)');
  act(() => feed.send('roster', [
    { id: 'a', name: 'Alex', leftAt: null, online: true },
    { id: 'b', name: 'Sam', leftAt: null, online: true },
  ]));
  const alert = { sequence: 7, sentAt: Date.now(), senderId: 'a', public: true, recipients: ['b'],
    text: 'Pull back', emergency: true, acknowledgements: [] };
  act(() => feed.send('chat:history', [alert]));
  expect(screen.queryByRole('alert')?.textContent ?? 'No visible alert', 'Emergency must be visible while chat is closed').toContain('Pull back');
  fetch.mockResolvedValueOnce(Response.json({ ...alert, acknowledgements: [{ actorId: 'b', recordedAt: Date.now() }] }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' })); });
  expect(fetch.mock.calls.at(-1)![0]).toMatch(/messages\/7\/ack$/);
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => feed.send('chat:message', alert));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => feed.send('chat:history', [alert]));
  expect(screen.queryByRole('alert')?.textContent ?? 'clear', 'Older replay must preserve the confirmed receipt').toBe('clear');
});

it('opens a read-only review and reconstructs the map before a participant left', async () => {
  const { Review } = await import('./Incidents');
  const events = [
    { type: 'participant.joined', actorId: 'a', name: 'Lee' },
    { type: 'participant.location', actorId: 'a', latitude: 18, longitude: 73 },
    { type: 'participant.left', actorId: 'a' },
  ].map((data, i) => ({ data, sequence: i + 1, recordedAt: i + 1 }));
  const fetch = vi.fn(async () => Response.json({
    incident: { name: 'Closed site', startedAt: 1, endedAt: 4 },
    participants: [{ id: 'a', name: 'Lee', joinedAt: 1, leftAt: 3 }], events, cursor: 3, more: false,
  }));
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/review/abc#' + invitation]} future={{v7_startTransition: true, v7_relativeSplatPath: true}}>
    <Routes><Route path="/review/:id" element={<Review/>}/></Routes>
  </MemoryRouter>);
  expect(await screen.findByText('Closed site')).toBeVisible();
  expect(await screen.findByTestId('map')).not.toHaveTextContent('Lee');
  fireEvent.change(screen.getByLabelText('Activity type'), { target: { value: 'All events' } });
  fireEvent.click(screen.getByRole('button', { name: /Lee moved/ }));
  expect(screen.getByTestId('map')).toHaveTextContent('Lee');
  expect(screen.getByText('Pick position')).toBeDisabled();
  expect(screen.queryByText('End incident')).toBeNull();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/abc/review?after=0'),
    expect.objectContaining({ method: 'GET', headers: expect.objectContaining({ Authorization: 'Bearer ' + invitation }) }));
});


it('uses room shortcuts without losing chat drafts or map access', async () => {
  sessionStorage.setItem('incident:abc', 'a'.repeat(64));
  const fetch = openEntry('/room/abc', true);
  await screen.findByText('Alex (you)');
  const nav = within(screen.getByLabelText('Room shortcuts'));
  const jump = (name: string) => fireEvent.click(nav.getByText(name));
  jump('Chat');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Check north entrance' } });
  jump('Team');
  expect(screen.getByLabelText('Invite your team')).toBeVisible();
  jump('Drones');
  jump('Map');
  jump('Chat');
  expect(screen.getByLabelText('Message')).toHaveValue('Check north entrance');
  fetch.mockResolvedValueOnce(Response.json({
    incident: { name: 'Site', startedAt: 1, endedAt: null }, participants: [],
    events: [{ data: { type: 'simulator.event', description: 'Test event' }, sequence: 1, recordedAt: 1 }],
    cursor: 1, more: false,
  }));
  jump('History');
  expect(await screen.findByText(/Catch up/)).toBeVisible();
  expect(screen.getByText('Hide timeline')).toBeVisible();
});

it('ends a disconnected session through the chat fallback when the socket is refused', async () => {
  sessionStorage.setItem('incident:abc', 'b'.repeat(64));
  const fetch = openEntry('/room/abc', false);
  await screen.findByText('Sam (you)');
  vi.useFakeTimers();
  try {
    fetch.mockResolvedValueOnce(Response.json({ error: 'Ended' }, { status: 410 }));
    act(() => feed.send('disconnect'));
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByText('Incident ended')).toBeVisible();
    expect(sessionStorage.getItem('incident:abc')).toBeNull();
    const calls = fetch.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(fetch.mock.calls).toHaveLength(calls);
  } finally {
    vi.useRealTimers();
  }
});
