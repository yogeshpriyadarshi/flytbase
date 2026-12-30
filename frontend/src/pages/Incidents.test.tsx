import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Entry, Room } from './Incidents';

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
