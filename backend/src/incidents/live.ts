import type { Server } from 'socket.io';
import { SIM_SITE, parseTopic } from '@cockpit/protocol';
import type { ChatMessage, AnnotationChange, AnnotationResult, LocatedParticipant, MapPoint, PublishMessage } from '@cockpit/protocol';
import { Recorder } from './recorder.js';
import { Fleet } from './fleet.js';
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
  const fleet = new Fleet(org);
  const assignments = new Map<string, string[]>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  const recorder = new Recorder(store);
  // Recording follows the incident lifetime, including periods with no sockets.
  function start(id: string) {
    const ids = store.droneIds(id);
    assignments.set(id, ids);
    recorder.capture(id, fleet.snapshot(ids).drones);
  }
  for (const id of store.openIds()) start(id);

  function simulator(description: string, deviceId?: string) {
    for (const [id, ids] of assignments) {
      if (deviceId && !ids.includes(deviceId)) continue;
      store.append(id, { type: 'simulator.event', actorId: null,
        description: deviceId ? deviceId + ' · ' + description : description });
    }
  }

  function broadcast() {
    for (const [id, ids] of assignments) {
      const snapshot = fleet.snapshot(ids);
      recorder.capture(id, snapshot.drones);
      ns.to(room(id)).emit('fleet', snapshot);
    }
  }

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
    const chat = store.chatUpdates(id, actorId, 0);
    socket.emit('chat:history', chat.messages, chat.cursor);
    socket.emit('annotations', store.annotations(id));
    const assigned = assignments.get(id) ?? store.droneIds(id);
    assignments.set(id, assigned);
    const owner = store.get(id)?.ownerId === actorId;
    if (owner) {
      socket.join('owners');
      socket.emit('catalog', fleet.catalog());
    }
    socket.emit('fleet', fleet.snapshot(assigned));
    socket.on('assign', (ids: string[], reply?: (ok: boolean) => void) => {
      if (typeof reply !== 'function') return;
      const allowed = new Set([...(assignments.get(id) ?? []), ...fleet.catalog().map(d => d.id)]);
      if (!owner || !Array.isArray(ids) || !ids.length || ids.length > allowed.size
        || new Set(ids).size !== ids.length || !ids.every(key => allowed.has(key))) return reply(false);
      store.assignDrones(id, actorId, ids);
      recorder.forget(id);
      start(id);
      ns.to(room(id)).emit('fleet', fleet.snapshot(ids));
      reply(true);
    });
    // A simulated pin stays at the chosen coordinates until moved. Confirm the
    // reporting client is still present without writing duplicate location events.
    socket.on('presence', () => {
      ns.to(room(id)).volatile.emit('presence', { actorId, at: Date.now() });
    });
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
    refresh, start, simulator,
    stop() {
      clearTimeout(flushTimer);
      assignments.clear();
    },
    drone(id: string, deviceId = 'drone-1') {
      if (!(assignments.get(id) ?? store.droneIds(id)).includes(deviceId)) return null;
      const d = fleet.device(deviceId);
      return d.connected && d.position ? { ...d.position, name: d.name } : null;
    },
    simStatus(connected: boolean) {
      if (fleet.connected !== connected) simulator(connected ? 'Simulator connected' : 'Simulator disconnected');
      fleet.connected = connected;
      broadcast();
    },
    publishMessage(id: string, message: ChatMessage) {
      const targets = message.public ? room(id) : [message.senderId, ...message.recipients].map(person);
      ns.to(targets).emit('chat:message', message);
    },
    kick: () => ns.disconnectSockets(true),
    revoke(id: string, memberId?: string) {
      if (!memberId) {
        assignments.delete(id);
        recorder.forget(id);
      }
      const target = memberId ? person(memberId) : room(id);
      ns.to(target).emit('revoked', memberId ? 'left' : 'ended');
      ns.in(target).disconnectSockets(true);
      if (memberId) refresh(id);
    },
    deliver(msg: PublishMessage, at: number) {
      const changed = fleet.ingest(msg, at);
      if (!changed) return;
      const topic = parseTopic(msg.topic);
      if (topic?.attribute === 'alerts') {
        const alert = msg.payload as { message?: unknown };
        if (typeof alert?.message === 'string') simulator('Alert · ' + alert.message, topic.deviceId);
      }
      if (changed === 'catalog') ns.to('owners').emit('catalog', fleet.catalog());
      if (changed !== 'reading') return broadcast();
      // Combine each simulator tick into one delivery per room.
      if (!flushTimer) flushTimer = setTimeout(() => {
        flushTimer = undefined;
        broadcast();
      }, 60);
    },
  };
}
