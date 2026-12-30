import type { Server } from 'socket.io';
import { DEVICES_TOPIC, SIM_SITE, topic } from '@cockpit/protocol';
import type { ChatMessage, AnnotationChange, AnnotationResult, DeviceInfo, GlobalPositionPayload, LocatedParticipant, MapPoint, PublishMessage, RoomDrone } from '@cockpit/protocol';
import { hash } from './router.js';
import type { IncidentStore } from './store.js';

function valid(point: MapPoint | null): point is MapPoint {
  return !!point && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90
    && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
}

export function attachIncidentRooms(io: Server, store: IncidentStore, org: string, refused: () => boolean) {
  const ns = io.of('/incidents');
  const room = (id: string) => 'incident:' + id;
  const person = (id: string) => 'member:' + id;
  const online = (id: string) => ns.adapter.rooms.has(person(id));
  const droneTopic = topic(org, 'drone-1', 'global_position');
  let available = false;
  let drone: RoomDrone | null = null;

  function refresh(id: string) {
    if (!ns.adapter.rooms.has(room(id))) return;
    const members: LocatedParticipant[] = store.participants(id).map(p => ({
      ...p, online: p.leftAt === null && online(p.id), location: store.lastLocation(id, p.id),
    }));
    ns.to(room(id)).emit('roster', members);
  }

  ns.use((socket, next) => {
    if (refused()) return next(new Error('unavailable'));
    const { token, id } = socket.handshake.auth;
    const member = typeof token === 'string' && store.session(hash(token));
    if (!member || member.incidentId !== id) return next(new Error('denied'));
    if (store.get(id)?.endedAt !== null) return next(new Error('ended'));
    if (member.leftAt !== null) return next(new Error('left'));
    socket.data.member = member;
    next();
  });

  ns.on('connection', socket => {
    const { id: actorId, incidentId: id } = socket.data.member;
    const first = !online(actorId);
    socket.join([room(id), person(actorId)]);
    if (first) {
      store.append(id, { type: 'participant.connected', actorId });
      if (!store.lastLocation(id, actorId)) {
        // Spread simulated responders around the starter site, keeping positions stable on reconnect.
        const index = store.participants(id).findIndex(p => p.id === actorId);
        const angle = index * 2.4;
        const radius = 0.0012 + Math.floor(index / 6) * 0.0006;
        store.append(id, { type: 'participant.location', actorId,
          latitude: SIM_SITE.latitude + radius * Math.cos(angle),
          longitude: SIM_SITE.longitude + radius * Math.sin(angle) });
      }
    }
    socket.emit('chat:history', store.messages(id, actorId));
    socket.emit('annotations', store.annotations(id));
    socket.emit('drone', drone);
    refresh(id);

    socket.on('annotate', (change: AnnotationChange, ack?: (result: AnnotationResult) => void) => {
      if (typeof ack !== 'function') return;
      try {
        const result = store.annotate(id, actorId, change);
        if (result.ok) ns.to(room(id)).emit('annotations', store.annotations(id));
        ack(result);
      } catch (error) {
        console.error('Failed to update incident map', error);
        ack({ ok: false, error: 'Map update could not be confirmed.' });
      }
    });

    socket.on('move', (point: MapPoint, ack?: (ok: boolean) => void) => {
      const reply = (ok: boolean) => { if (typeof ack === 'function') ack(ok); };
      if (!valid(point)) return reply(false);
      const { latitude, longitude } = point;
      store.append(id, { type: 'participant.location', actorId, latitude, longitude });
      refresh(id);
      reply(true);
    });

    socket.on('disconnect', () => {
      if (online(actorId) || store.get(id)?.endedAt !== null) return;
      if (store.participants(id).some(p => p.id === actorId && p.leftAt === null)) {
        store.append(id, { type: 'participant.disconnected', actorId });
        refresh(id);
      }
    });
  });

  return {
    refresh,
    drone: () => drone,
    publishMessage(id: string, message: ChatMessage) {
      const targets = message.public ? room(id) : [message.senderId, ...message.recipients].map(person);
      ns.to(targets).emit('chat:message', message);
    },
    kick: () => ns.disconnectSockets(true),
    revoke(id: string, memberId?: string) {
      const target = memberId ? person(memberId) : room(id);
      ns.to(target).emit('revoked', memberId ? 'left' : 'ended');
      ns.in(target).disconnectSockets(true);
      if (memberId) refresh(id);
    },
    // All demo incidents share just the designated simulator drone. Never relay arbitrary topics.
    deliver(msg: PublishMessage) {
      if (msg.topic === DEVICES_TOPIC && Array.isArray(msg.payload)) {
        available = msg.payload.some((d: DeviceInfo) => d.id === 'drone-1' && d.type === 'drone');
        if (!available) {
          drone = null;
          ns.emit('drone', null);
        }
      }
      if (msg.topic !== droneTopic || !available) return;
      const data = msg.payload as GlobalPositionPayload;
      if (!valid(data?.position) || !Number.isFinite(data.timestamp) || (drone && drone.timestamp >= data.timestamp)) return;
      const { latitude, longitude, height } = data.position;
      drone = { latitude, longitude, height, timestamp: data.timestamp };
      ns.volatile.emit('drone', drone);
    },
  };
}
