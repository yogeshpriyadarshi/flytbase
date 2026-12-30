import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IncidentStore } from '../src/incidents/store';

describe('incident storage', () => {
  let store: IncidentStore;
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'incident-store-'));
    path = join(dir, 'db', 'test.sqlite');
    store = new IncidentStore(path);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('replays offline broadcasts with the original audience and map revision after a restart', () => {
    const { id, ownerId } = store.create('Site', 'Owner');
    const sam = store.join(id, 'Sam');
    const mark = 'a'.repeat(64);
    const shape = { kind: 'pin' as const, label: 'Gate', points: [{ latitude: 18, longitude: 73 }] };
    store.annotate(id, ownerId, { id: mark, version: 0, shape });
    const draft = { requestId: 'b'.repeat(64), text: 'Evacuate', recipients: 'everyone' as const,
      emergency: true, context: { kind: 'annotation' as const, id: mark, version: 1 },
      file: { name: 'route.txt', type: 'text/plain' as const, base64: Buffer.from('East').toString('base64') } };
    const sent = store.sendMessage(id, ownerId, draft);
    store.annotate(id, ownerId, { id: mark, version: 1, shape: null });
    expect(store.sendMessage(id, ownerId, draft).sequence).toBe(sent.sequence);
    expect(() => store.sendMessage(id, ownerId, { ...draft, text: 'Different' })).toThrow('already sent');
    store.acknowledge(id, sam.id, sent.sequence);
    store.acknowledge(id, sam.id, sent.sequence);
    store.close();
    store = new IncidentStore(path);
    const late = store.join(id, 'Late');
    expect(store.messages(id, late.id)).toMatchObject([{ text: 'Evacuate', emergency: true,
      location: { annotation: { ...shape, version: 1 } }, recipients: [sam.id], acknowledgements: [{ actorId: sam.id }] }]);
    expect(store.attachment(id, sam.id, sent.sequence)?.toString()).toBe('East');
    expect(() => store.acknowledge(id, late.id, sent.sequence)).toThrow();
    expect(store.history(id).filter(e => e.data.type.startsWith('chat.'))).toHaveLength(2);
  });

  it('rejects invalid recipients, stale references, empty messages and disguised files without saving', () => {
    const { id, ownerId } = store.create('Site', 'Owner');
    const other = store.create('Other', 'Owner');
    const guest = store.join(id, 'Sam');
    const draft = { requestId: 'c'.repeat(64), text: 'Hi', emergency: false, recipients: [guest.id] };
    for (const patch of [
      { recipients: [] }, { recipients: [other.ownerId] }, { text: '  ' }, { emergency: true },
      { context: { kind: 'drone' as const } },
      { file: { name: 'photo.jpg', type: 'image/jpeg' as const, base64: 'SGk=' } },
    ]) expect(() => store.sendMessage(id, ownerId, { ...draft, ...patch })).toThrow();
    store.leave(id, guest.id);
    expect(() => store.sendMessage(id, ownerId, draft)).toThrow();
    expect(store.messages(id, ownerId)).toEqual([]);
  });

  it('keeps actor identity, sequence and dynamic telemetry across restarts', () => {
    const incident = store.create('Warehouse', 'Owner');
    const { id } = incident;
    const guest = store.join(id, 'Guest');
    store.append(id, { type: 'participant.location', actorId: guest.id, latitude: 18, longitude: 73 });
    const fields = { sensor: { temperature: 21 }, newField: 'ready' };
    store.append(id, { type: 'drone.telemetry', actorId: null, deviceId: 'drone-1', fields });
    store.close();
    store = new IncidentStore(path);
    expect(store.get(id)).toEqual(incident);
    expect(store.participants(id)[1]).toEqual(guest);
    expect(store.history(id, 3)).toMatchObject([
      { sequence: 4, data: { actorId: guest.id, latitude: 18 } },
      { sequence: 5, data: { fields } },
    ]);
    expect(store.leave(id, guest.id).sequence).toBe(6);
    expect(store.participants(id)[1].leftAt).toEqual(expect.any(Number));
    expect(() => store.leave(id, guest.id)).toThrow('Active participant');
  });

  it('isolates members and sequence numbers across incidents', () => {
    const a = store.create('A', 'Sam');
    const b = store.create('B', 'Sam');
    expect(() => store.append(a.id, { type: 'participant.connected', actorId: b.ownerId })).toThrow('Active participant');
    expect(() => store.end(a.id, b.ownerId)).toThrow('Owner required');
    expect(store.history(a.id).map(e => e.sequence)).toEqual([1, 2]);
    expect(store.history(b.id).map(e => e.sequence)).toEqual([1, 2]);
  });

  it('rolls back membership when the event write fails', () => {
    const { id } = store.create('A', 'Owner');
    const db = new Database(path);
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON incident_events BEGIN SELECT RAISE(ABORT, 'test failure'); END");
    db.close();
    expect(() => store.join(id, 'Guest')).toThrow('test failure');
    expect(store.participants(id)).toHaveLength(1);
    expect(store.history(id)).toHaveLength(2);
  });

  it('closes once and preserves the record even after reopening the database', () => {
    const { id, ownerId } = store.create('A', 'Owner');
    const guest = store.join(id, 'Guest');
    expect(() => store.end(id, guest.id)).toThrow('Owner required');
    store.leave(id, ownerId);
    const end = store.end(id, ownerId);
    store.close();
    store = new IncidentStore(path);
    expect(store.get(id)?.endedAt).toBe(end.recordedAt);
    expect(store.participants(id).every(p => p.leftAt !== null)).toBe(true);
    expect(() => store.join(id, 'Late')).toThrow('closed');
    expect(() => store.end(id, ownerId)).toThrow('closed');
    expect(() => store.append(id, { type: 'simulator.event', actorId: null, description: 'reset' })).toThrow('closed');
    expect(store.history(id).at(-1)).toEqual(end);
    const db = new Database(path);
    try {
      expect(() => db.exec('DELETE FROM incident_events')).toThrow('immutable');
      expect(() => db.exec('UPDATE incident_events SET recordedAt = 0')).toThrow('immutable');
      expect(() => db.exec('UPDATE incidents SET endedAt = NULL')).toThrow('closed');
    } finally {
      db.close();
    }
  });
  it('keeps revisions, rejects stale or unauthorized writes and preserves removal after restart', () => {
    const { id, ownerId } = store.create('Search', 'Owner');
    const guest = store.join(id, 'Sam');
    const other = store.join(id, 'Alex');
    const mark = 'f'.repeat(64);
    const shape = { kind: 'line' as const, label: 'Access', points: [
      { latitude: 18, longitude: 73 }, { latitude: 18.001, longitude: 73.001 },
    ] };
    const change = { id: mark, version: 0, shape };
    expect(store.annotate(id, guest.id, change)).toEqual({ ok: true });
    expect(store.annotate(id, guest.id, change).ok).toBe(false);
    expect(store.annotate(id, other.id, { ...change, version: 1, shape: null }).ok).toBe(false);
    const updated = { ...shape, label: 'South access', points: [...shape.points, { latitude: 18.002, longitude: 73 }] };
    expect(store.annotate(id, ownerId, { ...change, version: 1, shape: updated }).ok).toBe(true);
    expect(store.annotate(id, guest.id, { ...change, version: 1 }).ok).toBe(false);
    store.close();
    store = new IncidentStore(path);
    expect(store.annotations(id)).toMatchObject([{ ...updated, version: 2, creatorId: guest.id, updatedBy: ownerId }]);
    expect(store.annotate(id, guest.id, { id: mark, version: 2, shape: null }).ok).toBe(true);
    store.close();
    store = new IncidentStore(path);
    expect(store.annotations(id)).toEqual([]);
    expect(store.annotate(id, guest.id, change).ok).toBe(false);
    expect(store.history(id).slice(-3).map(e => e.data.type)).toEqual([
      'annotation.created', 'annotation.updated', 'annotation.deleted',
    ]);
    store.end(id, ownerId);
    expect(() => store.annotate(id, ownerId, change)).toThrow('closed');
  });

  it('rejects invalid geometry before recording any revision', () => {
    const { id, ownerId } = store.create('Site', 'Owner');
    const a = { latitude: 0, longitude: 0 };
    const b = { latitude: 1, longitude: 1 };
    const c = { latitude: 0, longitude: 1 };
    const d = { latitude: 1, longitude: 0 };
    for (const points of [[a,b], [a,b,a], [a,b,c,d], [a,b,{ latitude: 2, longitude: 2 }],
      [a,b,{ latitude: 100, longitude: 1 }], [a,b,{ latitude: NaN, longitude: 0 }]]) {
      expect(store.annotate(id, ownerId, { id: 'a'.repeat(64), version: 0,
        shape: { kind: 'area', label: 'Search', points } }).ok).toBe(false);
    }
    expect(store.history(id)).toHaveLength(2);
    expect(store.annotate(id, ownerId, { id: 'a'.repeat(64), version: 0,
      shape: { kind: 'area', label: 'Search', points: [a,c,b,d] } }).ok).toBe(true);
  });
});
