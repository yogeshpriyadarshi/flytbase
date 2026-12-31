import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ChatUpdates, ChatMessage, ChatDraft, Annotation, AnnotationChange, AnnotationResult, IncidentRoom, LocatedParticipant, MapPoint, DeviceInfo, FleetSnapshot } from '@cockpit/protocol';
import { config } from '../config';
import { AccessError, requestRoom } from '../api/incidents';

type Status = 'open' | 'ended' | 'denied' | 'left';

export function useLiveRoom(id: string, token: string, ownerLeft: boolean) {
  const [room, setRoom] = useState<IncidentRoom>();
  const [status, setStatus] = useState<Status>('open');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // A socket replay and an HTTP acknowledgement may arrive in either order.
  function merge(incoming: ChatMessage | ChatMessage[]) {
    setMessages(previous => {
      const byId = new Map(previous.map(m => [m.sequence, m]));
      let changed = false;
      for (const message of Array.isArray(incoming) ? incoming : [incoming]) {
        const current = byId.get(message.sequence);
        if (current && current.acknowledgements.length >= message.acknowledgements.length) continue;
        byId.set(message.sequence, message);
        changed = true;
      }
      return changed ? [...byId.values()].sort((a, b) => a.sequence - b.sequence) : previous;
    });
  }
  const [chatAvailable, setChatAvailable] = useState(false);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [members, setMembers] = useState<LocatedParticipant[]>([]);
  const [fleet, setFleet] = useState<FleetSnapshot>({ drones: [], simulatorConnected: false });
  const [catalog, setCatalog] = useState<Pick<DeviceInfo, 'id' | 'name'>[]>([]);
  const [presence, setPresence] = useState<Record<string, number>>({});
  const [offline, setOffline] = useState(true);
  const [now, setNow] = useState(Date.now);
  const connection = useRef<Socket>();

  useEffect(() => {
    if (status !== 'open' || ownerLeft || !token) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const socket = io(config.apiUrl + '/incidents', {
      autoConnect: false, auth: { id, token }, forceNew: true, reconnectionDelayMax: 4000,
    });
    connection.current = socket;
    function revoke(reason: Status) {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(retry);
      socket.disconnect();
      if (reason === 'left' && sessionStorage.getItem('incident:' + id) === token) {
        // Keep a departed owner's credential for the end action only.
        if (isOwner) sessionStorage.setItem('incident:' + id + ':left', 'yes');
        else sessionStorage.removeItem('incident:' + id);
      } else sessionStorage.removeItem('incident:' + id);
      setStatus(reason);
    }
    let isOwner = false;
    let fallback: ReturnType<typeof setTimeout>;
    let generation = 0;
    let cursor = 0;
    function cancelFallback() {
      generation++;
      clearTimeout(fallback);
    }
    function startFallback() {
      cancelFallback();
      const current = generation;
      setChatAvailable(false);
      async function poll() {
        if (cancelled || generation !== current) return;
        try {
          const page = await requestRoom<ChatUpdates>('/' + id + '/messages?after=' + cursor, token);
          if (cancelled || generation !== current) return;
          cursor = page.cursor;
          merge(page.messages);
          setMembers(previous => {
            const locations = new Map(previous.map(p => [p.id, p.location]));
            return page.participants.map(p => ({ ...p, online: false, location: locations.get(p.id) }));
          });
          setChatAvailable(true);
        } catch (e) {
          if (cancelled || generation !== current) return;
          if (e instanceof AccessError && [403, 410].includes(e.status)) {
            revoke(e.status === 410 ? 'ended' : 'denied');
            return;
          }
          setChatAvailable(false);
        }
        fallback = setTimeout(poll, 3000);
      }
      fallback = setTimeout(poll, 2000);
    }
    const reconnect = () => {
      if (cancelled || socket.active) return;
      clearTimeout(retry);
      retry = setTimeout(() => socket.connect(), 1500);
    };
    socket.on('roster', (people: LocatedParticipant[]) => {
      cancelFallback();
      setChatAvailable(true);
      setMembers(people);
      setOffline(false);
    });
    socket.on('chat:history', (history: ChatMessage[], sequence?: number) => {
      merge(history);
      cursor = sequence ?? 0;
    });
    socket.on('chat:message', merge);
    socket.on('fleet', setFleet);
    socket.on('catalog', setCatalog);
    const pulse = () => { if (socket.connected) socket.volatile.emit('presence'); };
    socket.on('connect', pulse);
    const heartbeat = setInterval(pulse, 1000);
    socket.on('presence', ({ actorId, at }: { actorId: string; at: number }) => {
      setPresence(previous => ({ ...previous, [actorId]: at }));
    });
    socket.on('annotations', setAnnotations);
    socket.on('revoked', revoke);
    socket.on('disconnect', () => {
      if (cancelled) return;
      setOffline(true);
      startFallback();
      reconnect();
    });
    socket.on('connect_error', err => {
      if (err.message === 'ended' || err.message === 'left' || err.message === 'denied') revoke(err.message);
      else reconnect();
    });

    // A browser can know the network is gone before the socket times out.
    function networkLost() {
      if (cancelled || !socket.connected) return;
      socket.disconnect();
    }
    function networkRestored() {
      if (cancelled || !isReady || socket.connected) return;
      clearTimeout(retry);
      socket.connect();
    }
    let isReady = false;
    window.addEventListener('offline', networkLost);
    window.addEventListener('online', networkRestored);

    async function open() {
      try {
        const initial = await requestRoom<IncidentRoom>('/' + id, token);
        if (cancelled) return;
        isReady = true;
        isOwner = Boolean(initial.invitation);
        if (initial.reviewKey) sessionStorage.setItem('review:' + id, initial.reviewKey);
        setRoom(initial);
        setMembers(initial.participants.map(p => ({ ...p, online: false })));
        startFallback();
        socket.connect();
      } catch (e) {
        if (cancelled) return;
        if (e instanceof AccessError && [410, 403].includes(e.status)) revoke(e.status === 410 ? 'ended' : 'denied');
        else retry = setTimeout(open, 2000);
      }
    }
    void open();
    return () => {
      cancelled = true;
      cancelFallback();
      window.removeEventListener('offline', networkLost);
      window.removeEventListener('online', networkRestored);
      clearInterval(clock);
      clearInterval(heartbeat);
      clearTimeout(retry);
      connection.current = undefined;
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [id, token, status, ownerLeft]);

  async function assign(ids: string[]) {
    const socket = connection.current;
    if (offline || !socket?.connected) return false;
    try {
      return await socket.timeout(5000).emitWithAck('assign', ids) === true;
    } catch {
      return false;
    }
  }

  async function move(position: MapPoint) {
    const socket = connection.current;
    if (!socket?.connected || offline) return false;
    try {
      return await socket.timeout(4000).emitWithAck('move', position) === true;
    } catch {
      return false;
    }
  }
  async function annotate(change: AnnotationChange): Promise<AnnotationResult> {
    const socket = connection.current;
    if (!socket?.connected || offline) return { ok: false, error: 'Reconnect before sharing changes.' };
    try {
      return await socket.timeout(5000).emitWithAck('annotate', change);
    } catch {
      return { ok: false, error: 'Update unconfirmed. Check the shared map before retrying.' };
    }
  }

  async function sendChat(input: ChatDraft | number) {
    const ack = typeof input === 'number';
    const path = '/' + id + '/messages' + (ack ? '/' + input + '/ack' : '');
    merge(await requestRoom<ChatMessage>(path, token, ack ? {} : input));
  }

  return { room, chatAvailable, messages, sendChat, annotations, annotate, members, status, setStatus, fleet, catalog, assign, presence, offline, now, move };
}
