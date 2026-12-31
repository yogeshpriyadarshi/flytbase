import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createApp } from '../../backend/src/app';
import { config } from '../src/config';
import { newSecret, requestRoom } from '../src/api/incidents';
import { Room } from '../src/pages/Incidents';
import type { ChatMessage, IncidentRoom, IncidentTimeline } from '@cockpit/protocol';

// Run the real room, API, incident socket and SQLite store without a WebGL context.
vi.mock('../src/components/ResponseMap', () => ({ ResponseMap: () => null }));

it('keeps emergency delivery and receipts working through socket refusal, replay and closure', async () => {
  const server = createApp({
    simSharedSecret: newSecret(), simUrl: 'http://127.0.0.1:1', orgId: 'test', corsOrigin: ['*'],
    videoApiUrl: 'http://127.0.0.1:1', videoRtspInternal: '', videoWhepPublicUrl: '', videoSampleFiles: [],
  });
  await new Promise<void>(resolve => server.httpServer.listen(0, '127.0.0.1', resolve));
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP port');
  const previous = config.apiUrl;
  config.apiUrl = 'http://127.0.0.1:' + address.port;
  const owner = newSecret(), guest = newSecret();
  let view: ReturnType<typeof render> | undefined;
  try {
    const { id } = await requestRoom<{ id: string }>('', owner, { name: 'Recovery drill', ownerName: 'Sam' });
    const path = '/' + id;
    const room = await requestRoom<IncidentRoom>(path, owner);
    await requestRoom(path + '/join', guest, { name: 'Lee', invitation: room.invitation });
    sessionStorage.setItem('incident:' + id, guest);
    view = render(<MemoryRouter initialEntries={['/room' + path]} future={{v7_startTransition: true, v7_relativeSplatPath: true}}>
      <Routes><Route path="/room/:id" element={<Room/>}/></Routes>
    </MemoryRouter>);
    const move = await screen.findByText('Move my pin');
    await waitFor(() => expect(move).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Chat', expanded: false }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'My draft' } });
    await act(async () => { await server.faults.apply({ kind: 'socket-refuse', seconds: 30 }); });
    await waitFor(() => expect(move).toBeDisabled());
    await requestRoom(path + '/messages', owner, {
      requestId: newSecret(), recipients: 'everyone', emergency: true, text: 'Leave the roof',
    });
    const confirm = await screen.findAllByRole('button', { name: 'Acknowledge' }, { timeout: 5000 });
    expect(screen.getByText(/Chat available/)).toBeVisible();
    expect(move).toBeDisabled();
    fireEvent.click(confirm[0]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await act(async () => { await server.faults.clear(); });
    await waitFor(() => expect(move).toBeEnabled(), { timeout: 5000 });
    expect(screen.getByLabelText('Message')).toHaveValue('My draft');
    expect(screen.getAllByText('Leave the roof')).toHaveLength(1);
    await act(async () => {
      const { messages } = await requestRoom<{ messages: ChatMessage[] }>(path + '/messages', owner);
      expect(messages[0].acknowledgements).toHaveLength(1);
      const delta = await requestRoom<{ messages: ChatMessage[] }>(path + '/messages?after=' + messages[0].sequence, owner);
      expect(delta.messages[0]?.acknowledgements.length ?? 0,
        'Owner polling after the original message must receive the guest receipt').toBe(1);
      expect(delta.messages).toEqual(messages);
    });
    await act(async () => { await requestRoom(path + '/end', owner, {}); });
    expect(await screen.findByText('Incident ended')).toBeVisible();
    expect(sessionStorage.getItem('incident:' + id)).toBeNull();
    await expect(requestRoom(path + '/messages', guest)).rejects.toMatchObject({ status: 410 });
    const review = await requestRoom<IncidentTimeline>(path + '/review', room.reviewKey!);
    expect(review.events.filter(e => e.data.type === 'chat.acknowledged')).toHaveLength(1);
    expect(review.events.at(-1)?.data.type).toBe('incident.ended');
  } finally {
    view?.unmount();
    config.apiUrl = previous;
    sessionStorage.clear();
    await new Promise<void>(resolve => server.io.close(() => resolve()));
  }
}, 20000);
