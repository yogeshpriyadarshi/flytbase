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
});
