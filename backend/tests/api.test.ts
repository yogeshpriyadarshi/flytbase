import { randomBytes } from 'node:crypto';
import type { ChatMessage, Annotation, LocatedParticipant, FleetSnapshot } from '@cockpit/protocol';
import { afterEach, afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { createApp } from '../src/app';
import { DEVICES_TOPIC, topic } from '@cockpit/protocol';

const SIM_SECRET = 'sim-secret';
let app: ReturnType<typeof createApp>;
let baseUrl = '';

beforeAll(async () => {
  app = createApp({
    simSharedSecret: SIM_SECRET,
    simUrl: 'http://127.0.0.1:1',
    corsOrigin: ['*'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: 'rtsp://localhost:8554',
    videoWhepPublicUrl: 'http://localhost:8889',
    videoSampleFiles: ['/samples/sample-1.mp4', '/samples/sample-2.mp4'],
  });
  await new Promise<void>((r) => app.httpServer.listen(0, r));
  const addr = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => {
  app.io.close();
  app.httpServer.close();
});

function connect(auth: Record<string, unknown>, ns = '/'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = ioc(`${baseUrl}${ns}`, { auth, transports: ['websocket'], reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', (e) => reject(e));
  });
}

describe('http', () => {
  it('serves health without auth and the dashboard page', async () => {
    const h = await request(app.app).get('/api/health');
    expect(h.status).toBe(200);
    expect(h.body.simulator).toBe('disconnected');
    const d = await request(app.app).get('/dashboard');
    expect(d.status).toBe(200);
    expect(d.text).toContain('Cockpit Control Panel');
  });

  it('validates control bodies and reports 502 when the simulator is unreachable', async () => {
    expect((await request(app.app).post('/api/control/sim').send({ action: 'bogus' })).status).toBe(400);
    expect((await request(app.app).post('/api/control/command').send({ deviceId: 'drone-1', type: 'fly' })).status).toBe(400);
    expect((await request(app.app).post('/api/control/command').send({ deviceId: 'drone-1', type: 'takeoff' })).status).toBe(502);
  });
});

describe('socket', () => {
  it('refuses a simulator without the shared secret', async () => {
    await expect(connect({ secret: 'wrong' }, '/sim')).rejects.toThrow('unauthorized');
  });

  it('accepts clients without auth, fans out publishes and replays retained values', async () => {
    const sim = await connect({ secret: SIM_SECRET }, '/sim');
    const client = await connect({ 'org-id': 'flytbase' });
    const t = topic('flytbase', 'drone-1', 'battery');

    const first = new Promise<unknown>((r) => client.once(t, r));
    client.emit('Subscribe', { topic: t });
    sim.emit('publish', { topic: t, payload: { percent: 77 } });
    expect(await first).toEqual({ percent: 77 });

    sim.emit('publish', { topic: DEVICES_TOPIC, payload: [{ id: 'drone-1', type: 'drone', name: 'Drone 1' }] });
    await new Promise((r) => setTimeout(r, 50));

    const late = await connect({});
    const replayedBattery = new Promise<unknown>((r) => late.once(t, r));
    const replayedDevices = new Promise<unknown>((r) => late.once(DEVICES_TOPIC, r));
    late.emit('Subscribe', { topic: t });
    late.emit('Subscribe', { topic: DEVICES_TOPIC });
    expect(await replayedBattery).toEqual({ percent: 77 });
    expect(await replayedDevices).toEqual([{ id: 'drone-1', type: 'drone', name: 'Drone 1' }]);

    const ack = await new Promise<{ ok: boolean; error?: string }>((r) => late.emit('command', { deviceId: 'drone-1' }, r));
    expect(ack.ok).toBe(false);

    sim.close();
    client.close();
    late.close();
  });
});

describe('live incident rooms', () => {
  const sockets: Socket[] = [];
  const secret = () => randomBytes(32).toString('hex');
  async function create() {
    const token = secret();
    const { body: { id } } = await request(app.app).post('/api/incidents')
      .set('Authorization', 'Bearer ' + token).send({ name: 'Site', ownerName: 'Alex' }).expect(201);
    const { body } = await request(app.app).get('/api/incidents/' + id).set('Authorization', 'Bearer ' + token);
    return { token, id, reviewKey: body.reviewKey, invitation: body.invitation, ownerId: body.selfId };
  }

  function open(id: string, token: string) {
    const socket = ioc(baseUrl + '/incidents', {
      transports: ['websocket'], forceNew: true, reconnection: false, auth: { id, token },
    });
    sockets.push(socket);
    return socket;
  }

  function next<T = LocatedParticipant[]>(socket: Socket, event = 'roster') {
    return new Promise<T>(resolve => socket.once(event, resolve));
  }

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.close();
  });

  it('synchronizes movement, preserves the last position and restores the roster on reconnect', async () => {
    const { token, id, invitation, ownerId } = await create();
    const owner = open(id, token);
    expect(await next(owner)).toMatchObject([{ id: ownerId, online: true }]);
    const guestToken = secret();
    const joined = next(owner);
    await request(app.app).post('/api/incidents/' + id + '/join').set('Authorization', 'Bearer ' + guestToken)
      .send({ name: 'Sam', invitation }).expect(201);
    expect((await joined)[1].online).toBe(false);
    const connected = next(owner);
    const guest = open(id, guestToken);
    const roster = await next(guest);
    expect(await connected).toEqual(roster);
    expect(roster[1].online).toBe(true);
    const before = app.incidents.history(id).length;
    expect(await guest.emitWithAck('move', { latitude: 999, longitude: 0 })).toBe(false);
    expect(app.incidents.history(id)).toHaveLength(before);
    const position = { latitude: 18.56, longitude: 73.69 };
    const moved = next(owner);
    expect(await guest.emitWithAck('move', { ...position, actorId: ownerId })).toBe(true);
    const result = await moved;
    expect(result[1].location).toMatchObject(position);
    expect(result[0].location).toEqual(roster[0].location);
    const offline = next(owner);
    guest.close();
    expect((await offline)[1]).toMatchObject({ online: false, location: position });
    const again = open(id, guestToken);
    expect((await next(again))[1]).toMatchObject({ online: true, location: position });
    expect(app.incidents.participants(id)).toHaveLength(2);
    const left = next<string>(again, 'revoked');
    await request(app.app).post('/api/incidents/' + id + '/leave').set('Authorization', 'Bearer ' + guestToken).expect(204);
    expect(await left).toBe('left');
    await expect(connect({ id, token: guestToken }, '/incidents')).rejects.toThrow('left');
  });

  it('rejects cross-room credentials, sends no other roster and revokes all tabs at closure', async () => {
    const a = await create();
    const b = await create();
    await expect(connect({ id: b.id, token: a.token }, '/incidents')).rejects.toThrow('denied');
    await expect(connect({ id: a.id, token: a.invitation }, '/incidents')).rejects.toThrow('denied');
    const outsider = open(b.id, b.token);
    await next(outsider);
    const foreign: unknown[] = [];
    outsider.on('roster', list => foreign.push(list));
    const first = open(a.id, a.token);
    await next(first);
    const second = open(a.id, a.token);
    await next(second);
    first.close();
    const seen = next(second);
    await second.emitWithAck('move', { latitude: 0, longitude: 0 });
    expect((await seen)[0].online).toBe(true);
    expect(app.incidents.history(a.id).filter(e => e.data.type === 'participant.connected')).toHaveLength(1);
    const closed = next<string>(second, 'revoked');
    await request(app.app).post('/api/incidents/' + a.id + '/end').set('Authorization', 'Bearer ' + a.token).expect(204);
    expect(await closed).toBe('ended');
    await expect(connect({ id: a.id, token: a.token }, '/incidents')).rejects.toThrow('ended');
    expect(foreign).toHaveLength(0);
    expect(outsider.connected).toBe(true);
  });

  it('isolates closed reviews, preserves public files and records simulator actions without a viewer', async () => {
    const { id, token, invitation, reviewKey } = await create();
    const url = '/api/incidents/' + id;
    const owner = 'Bearer ' + token;
    const reviewer = 'Bearer ' + reviewKey;
    await request(app.app).get(url + '/review').set('Authorization', reviewer).expect(403);
    await request(app.app).get(url + '/activity').set('Authorization', reviewer).expect(403);
    await request(app.app).post('/api/control/fault').send({ kind: 'socket-delay', value: 10 }).expect(200);
    await request(app.app).delete('/api/control/fault/socket-delay').expect(200);
    const sent = await request(app.app).post(url + '/messages').set('Authorization', owner)
      .send({ requestId: secret(), recipients: 'everyone', text: 'Report', emergency: false,
        file: { name: 'note.txt', type: 'text/plain', base64: 'SGk=' } }).expect(200);
    const late = 'Bearer ' + secret();
    await request(app.app).post(url + '/join').set('Authorization', late).send({ name: 'Lee', invitation }).expect(201);
    const page = await request(app.app).get(url + '/activity').set('Authorization', late).expect(200);
    expect(page.body.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ data: expect.objectContaining({ type: 'drone.telemetry' }) }),
      expect.objectContaining({ data: expect.objectContaining({ description: 'Fault cleared · socket-delay' }) }),
      expect.objectContaining({ sequence: sent.body.sequence }),
    ]));
    await request(app.app).post(url + '/end').set('Authorization', owner).expect(204);
    await request(app.app).get(url + '/activity').set('Authorization', late).expect(410);
    for (const auth of [owner, late, 'Bearer ' + invitation, 'Bearer ' + (await create()).reviewKey]) {
      await request(app.app).get(url + '/review').set('Authorization', auth).expect(403);
    }
    await request(app.app).post(url + '/messages').set('Authorization', reviewer).send({}).expect(403);
    const review = await request(app.app).get(url + '/review?after=' + page.body.cursor).set('Authorization', reviewer).expect(200);
    expect(review.body.events).toMatchObject([{ data: { type: 'incident.ended' } }]);
    expect(review.body.participants[1].leftAt).toBe(review.body.incident.endedAt);
    const file = await request(app.app).get(url + '/review/messages/' + sent.body.sequence + '/file')
      .set('Authorization', reviewer).expect(200);
    expect(file.body.toString()).toBe('Hi');
  });

  it('limits private messages, acknowledgements, replay and attachments to the selected group', async () => {
    const { id, token, invitation, reviewKey } = await create();
    const url = '/api/incidents/' + id;
    const people = [];
    for (const name of ['Sender', 'Medic', 'Pilot']) {
      const auth = 'Bearer ' + secret();
      await request(app.app).post(url + '/join').set('Authorization', auth).send({ name, invitation }).expect(201);
      const room = await request(app.app).get(url).set('Authorization', auth).expect(200);
      const socket = open(id, auth.slice(7));
      await next(socket);
      people.push({ auth, socket, actor: room.body.selfId });
    }
    const [sender, medic, pilot] = people;
    const owner = open(id, token);
    await next(owner);
    const received: ChatMessage[] = [];
    owner.on('chat:message', message => received.push(message));
    const text = 'Private field report';
    const bytes = Buffer.alloc(130000, 65);
    const draft = { text, recipients: [medic.actor, pilot.actor], emergency: false, requestId: secret(),
      file: { name: 'report.txt', type: 'text/plain', base64: bytes.toString('base64') } };
    const deliveries = people.map(p => next<ChatMessage>(p.socket, 'chat:message'));
    const sent = await request(app.app).post(url + '/messages').set('Authorization', sender.auth).send(draft).expect(200);
    for (const message of await Promise.all(deliveries)) {
      expect(message.text).toBe(text);
      expect(message.file).not.toHaveProperty('base64');
    }
    const path = url + '/messages/' + sent.body.sequence;
    await request(app.app).get(path + '/file').set('Authorization', 'Bearer ' + token).expect(404);
    await request(app.app).post(path + '/ack').set('Authorization', 'Bearer ' + token).expect(400);
    const file = await request(app.app).get(path + '/file').set('Authorization', medic.auth).expect(200);
    expect(bytes.equals(file.body)).toBe(true);
    const seen = next<ChatMessage>(sender.socket, 'chat:message');
    await request(app.app).post(path + '/ack').set('Authorization', medic.auth).expect(200);
    expect((await seen).acknowledgements).toMatchObject([{ actorId: medic.actor }]);
    expect(await next<ChatMessage[]>(open(id, pilot.auth.slice(7)), 'chat:history')).toMatchObject([{ text }]);
    expect(await next<ChatMessage[]>(open(id, token), 'chat:history')).toEqual([]);
    expect(received).toHaveLength(0);
    const fallback = url + '/messages?after=' + sent.body.sequence;
    expect((await request(app.app).get(fallback).set('Authorization', pilot.auth).expect(200)).body.messages)
      .toMatchObject([{ text, acknowledgements: [{ actorId: medic.actor }] }]);
    const excluded = await request(app.app).get(fallback).set('Authorization', 'Bearer ' + token).expect(200);
    expect(excluded.body.messages).toEqual([]);
    await request(app.app).get(url + '/messages?after=-1').set('Authorization', sender.auth).expect(400);
    const activity = url + '/activity?after=' + sent.body.sequence;
    const privatePage = await request(app.app).get(activity).set('Authorization', pilot.auth).expect(200);
    expect(privatePage.text).toContain('chat.acknowledged');
    const filtered = await request(app.app).get(activity).set('Authorization', 'Bearer ' + token).expect(200);
    expect(filtered.text).not.toContain('chat.acknowledged');
    await request(app.app).post(url + '/leave').set('Authorization', medic.auth).expect(204);
    await request(app.app).get(path + '/file').set('Authorization', medic.auth).expect(403);
    await request(app.app).get(fallback).set('Authorization', medic.auth).expect(403);
    await request(app.app).post(url + '/end').set('Authorization', 'Bearer ' + token).expect(204);
    await request(app.app).get(path + '/file').set('Authorization', pilot.auth).expect(410);
    const review = await request(app.app).get(url + '/review').set('Authorization', 'Bearer ' + reviewKey).expect(200);
    expect(review.text).not.toMatch(/Private field report|report.txt|chat.acknowledged/);
    await request(app.app).get(url + '/review/messages/' + sent.body.sequence + '/file')
      .set('Authorization', 'Bearer ' + reviewKey).expect(404);
  });

  it('shares marks only with the incident, including late join, reconnect and removal', async () => {
    const a = await create();
    const b = await create();
    const owner = open(a.id, a.token);
    const outsider = open(b.id, b.token);
    await Promise.all([next(owner), next(outsider)]);
    const leaked: unknown[] = [];
    outsider.on('annotations', data => leaked.push(data));
    const change = { id: secret(), version: 0, shape: { kind: 'pin', label: 'Access',
      points: [{ latitude: 18.561, longitude: 73.695 }] } };
    expect(await owner.emitWithAck('annotate', change)).toEqual({ ok: true });
    const guestToken = secret();
    await request(app.app).post('/api/incidents/' + a.id + '/join').set('Authorization', 'Bearer ' + guestToken)
      .send({ name: 'Sam', invitation: a.invitation }).expect(201);
    const guest = open(a.id, guestToken);
    expect(await next<Annotation[]>(guest, 'annotations')).toMatchObject([{ ...change.shape, version: 1 }]);
    const changed = next<Annotation[]>(guest, 'annotations');
    const edit = { ...change, shape: { ...change.shape, label: 'Closed' }, version: 1 };
    expect(await owner.emitWithAck('annotate', edit)).toEqual({ ok: true });
    expect(await changed).toMatchObject([{ label: 'Closed', version: 2 }]);
    guest.close();
    const again = open(a.id, guestToken);
    expect(await next<Annotation[]>(again, 'annotations')).toMatchObject([{ label: 'Closed', version: 2 }]);
    const removed = next<Annotation[]>(again, 'annotations');
    expect(await owner.emitWithAck('annotate', { id: change.id, version: 2, shape: null })).toEqual({ ok: true });
    expect(await removed).toEqual([]);
    expect(leaked).toHaveLength(0);
    expect(app.incidents.annotations(b.id)).toEqual([]);
  });

  it('retains the last battery sample through dropped telemetry and marks simulator loss independently', async () => {
    const { id, token } = await create();
    const sim = await connect({ secret: SIM_SECRET }, '/sim');
    sockets.push(sim);
    app.publish({ topic: DEVICES_TOPIC, payload: [{ id: 'drone-1', type: 'drone' }] });
    const owner = open(id, token);
    await next(owner);
    const payloadTopic = topic('flytbase', 'drone-1', 'battery');
    try {
      const sample = next<FleetSnapshot>(owner, 'fleet');
      app.publish({ topic: payloadTopic, payload: { percent: 70 } });
      const battery = (await sample).drones[0].samples.battery;
      expect(battery.value).toEqual({ percent: 70 });
      await app.faults.apply({ kind: 'socket-drop', value: 100 });
      app.publish({ topic: payloadTopic, payload: { percent: 60 } });
      const lost = next<FleetSnapshot>(owner, 'fleet');
      sim.close();
      const snapshot = await lost;
      expect(snapshot.simulatorConnected).toBe(false);
      expect(snapshot.drones[0].samples.battery).toEqual(battery);
      expect(owner.connected).toBe(true);
    } finally {
      await app.faults.clear('socket-drop');
    }
  });

  it('scopes the fleet, rejects guest assignment and preserves the selection across reconnects', async () => {
    const { id, token, invitation } = await create();
    const url = '/api/incidents/' + id;
    const sim = await connect({ secret: SIM_SECRET }, '/sim');
    sockets.push(sim);
    const guestToken = secret();
    await request(app.app).post(url + '/join').set('Authorization', 'Bearer ' + guestToken)
      .send({ name: 'Sam', invitation }).expect(201);
    const inventory = ['drone-1', 'drone-2', 'drone-5'].map(id => ({ id, name: id, type: 'drone' }));
    app.publish({ topic: DEVICES_TOPIC, payload: inventory });
    const owner = open(id, token);
    expect(await next(owner, 'catalog')).toEqual(inventory.map(({ id, name }) => ({ id, name })));
    const guest = open(id, guestToken);
    const initial = await next<FleetSnapshot>(guest, 'fleet');
    expect(initial.drones.map(d => d.id)).toEqual(['drone-1', 'drone-2', 'drone-3', 'drone-4']);
    expect(await guest.emitWithAck('assign', ['drone-5'])).toBe(false);
    expect(await owner.emitWithAck('assign', ['unknown'])).toBe(false);
    const assigned = next<FleetSnapshot>(guest, 'fleet');
    expect(await owner.emitWithAck('assign', ['drone-2', 'drone-5'])).toBe(true);
    expect((await assigned).drones.map(d => d.id)).toEqual(['drone-2', 'drone-5']);
    for (const device of ['drone-1', 'drone-2']) {
      app.publish({ topic: topic('flytbase', device, 'alerts'), payload: { message: 'Low battery' } });
    }
    const alerts = app.incidents.history(id).filter(e => e.data.type === 'simulator.event' && e.data.description.includes('Low battery'));
    expect(alerts.map(e => e.data)).toEqual([{ type: 'simulator.event', actorId: null, description: 'drone-2 · Alert · Low battery' }]);
    const position = { latitude: 18, longitude: 73, height: 25 };
    const now = Date.now();
    const latest = next<FleetSnapshot>(guest, 'fleet');
    for (const [device, timestamp] of [['drone-1', now], ['drone-2', now], ['drone-2', now - 1]] as const) {
      app.publish({ topic: topic('flytbase', device, 'global_position'), payload: { timestamp, position } });
    }
    expect((await latest).drones[0].position).toEqual({ ...position, timestamp: now });
    const send = (deviceId: string) => request(app.app).post(url + '/messages').set('Authorization', 'Bearer ' + guestToken)
      .send({ requestId: secret(), text: 'Here', recipients: 'everyone', emergency: false, context: { kind: 'drone', deviceId } });
    await send('drone-1').expect(400);
    expect((await send('drone-2').expect(200)).body.location.label).toBe('drone-2');
    owner.close();
    guest.close();
    const restored = await next<FleetSnapshot>(open(id, token), 'fleet');
    expect(restored.drones.map(d => d.id)).toEqual(['drone-2', 'drone-5']);
    expect(restored.drones[0].position?.timestamp).toBe(now);
  });
});
