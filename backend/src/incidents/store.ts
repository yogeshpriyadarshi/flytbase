import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { Annotation, AnnotationChange, AnnotationResult, Incident, IncidentActivity, IncidentEvent, IncidentEventData, Participant } from '@cockpit/protocol';
import { validateChange } from './annotations.js';
import { accessSchema, schema } from './schema.js';

export class IncidentStore {
  private readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const db = this.db = new Database(path);
    try {
      db.pragma('foreign_keys = ON');
      db.pragma('journal_mode = WAL');
      db.transaction(() => {
        const version = db.pragma('user_version', { simple: true });
        if (version === 0) db.exec(schema);
        if (version === 0 || version === 1) db.exec(accessSchema);
        else if (version !== 2) throw new Error('Unsupported incident database version');
        db.exec(`CREATE INDEX IF NOT EXISTS participant_locations ON incident_events(incidentId, actorId, sequence)
          WHERE json_extract(data, '$.type') = 'participant.location'`);
      }).immediate();
    } catch (error) {
      db.close();
      throw error;
    }
  }

  session(tokenHash: string) {
    return this.db.prepare<[string], Participant>(`
      SELECT p.* FROM incident_sessions s JOIN participants p
      ON p.incidentId = s.incidentId AND p.id = s.participantId WHERE s.tokenHash = ?
    `).get(tokenHash);
  }

  invited(id: string, tokenHash: string) {
    return !!this.db.prepare('SELECT 1 FROM incident_invites WHERE incidentId = ? AND tokenHash = ?')
      .get(id, tokenHash);
  }

  // Bind credentials and membership in the same transaction, including the audit events.
  startSession(name: string, owner: string, tokenHash: string, inviteHash: string) {
    return this.db.transaction(() => {
      const incident = this.create(name, owner);
      this.db.prepare('INSERT INTO incident_sessions VALUES (?, ?, ?)').run(tokenHash, incident.id, incident.ownerId);
      this.db.prepare('INSERT INTO incident_invites VALUES (?, ?)').run(incident.id, inviteHash);
      return incident;
    }).immediate();
  }

  joinSession(id: string, name: string, tokenHash: string) {
    return this.db.transaction(() => {
      const member = this.join(id, name);
      this.db.prepare('INSERT INTO incident_sessions VALUES (?, ?, ?)').run(tokenHash, id, member.id);
      return member;
    }).immediate();
  }

  close() {
    this.db.close();
  }

  get(id: string): Incident | undefined {
    return this.db.prepare<[string], Incident>('SELECT * FROM incidents WHERE id = ?').get(id);
  }

  participants(id: string): Participant[] {
    return this.db.prepare<[string], Participant>(
      'SELECT * FROM participants WHERE incidentId = ? ORDER BY joinedAt, rowid'
    ).all(id);
  }

  lastLocation(incidentId: string, actorId: string) {
    const row = this.db.prepare<[string, string], { data: string; recordedAt: number }>(`
      SELECT data, recordedAt FROM incident_events WHERE incidentId = ? AND actorId = ?
      AND json_extract(data, '$.type') = 'participant.location' ORDER BY sequence DESC LIMIT 1
    `).get(incidentId, actorId);
    if (!row) return;
    const { latitude, longitude } = JSON.parse(row.data);
    return { latitude, longitude, recordedAt: row.recordedAt };
  }

  history(id: string, after = 0): IncidentEvent[] {
    type Row = Omit<IncidentEvent, 'data'> & { data: string };
    return this.db.prepare<[string, number], Row>(`
      SELECT incidentId, sequence, recordedAt, data FROM incident_events
      WHERE incidentId = ? AND sequence > ? ORDER BY sequence
    `).all(id, after).map(row => ({ ...row, data: JSON.parse(row.data) }));
  }

  create(name: string, ownerName: string): Incident {
    return this.db.transaction(() => {
      const incident: Incident = {
        id: randomUUID(), name: name.trim(), ownerId: randomUUID(), startedAt: Date.now(), endedAt: null,
      };
      this.db.prepare('INSERT INTO incidents VALUES (@id, @name, @ownerId, @startedAt, @endedAt)').run(incident);
      this.addMember(incident.id, incident.ownerId, ownerName, incident.startedAt);
      this.record(incident.id, { type: 'incident.started', actorId: incident.ownerId, name: incident.name }, incident.startedAt);
      this.record(incident.id, { type: 'participant.joined', actorId: incident.ownerId, name: ownerName.trim() }, incident.startedAt);
      return incident;
    }).immediate();
  }

  join(id: string, name: string): Participant {
    return this.db.transaction(() => {
      this.active(id);
      const member = this.addMember(id, randomUUID(), name, Date.now());
      this.record(id, { type: 'participant.joined', actorId: member.id, name: member.name }, member.joinedAt);
      return member;
    }).immediate();
  }

  leave(id: string, actorId: string) {
    return this.db.transaction(() => {
      this.active(id);
      const event = this.record(id, { type: 'participant.left', actorId });
      this.db.prepare('UPDATE participants SET leftAt = ? WHERE incidentId = ? AND id = ?')
        .run(event.recordedAt, id, actorId);
      return event;
    }).immediate();
  }

  end(id: string, actorId: string) {
    return this.db.transaction(() => {
      if (this.active(id).ownerId !== actorId) throw new Error('Owner required');
      const event = this.record(id, { type: 'incident.ended', actorId });
      this.db.prepare('UPDATE participants SET leftAt = ? WHERE incidentId = ? AND leftAt IS NULL')
        .run(event.recordedAt, id);
      this.db.prepare('UPDATE incidents SET endedAt = ? WHERE id = ?').run(event.recordedAt, id);
      return event;
    }).immediate();
  }

  append(id: string, activity: IncidentActivity) {
    return this.db.transaction(() => {
      this.active(id);
      return this.record(id, activity);
    }).immediate();
  }

  // The immutable event log is also the source of truth for map revisions.
  private latestShapes(id: string) {
    return this.db.prepare<[string], { data: string }>(`
      SELECT data FROM (
        SELECT data, row_number() OVER (
          PARTITION BY json_extract(data, '$.annotation.id') ORDER BY sequence DESC
        ) AS rank, sequence
        FROM incident_events WHERE incidentId = ? AND json_extract(data, '$.type') LIKE 'annotation.%'
      ) WHERE rank = 1 ORDER BY sequence DESC
    `).all(id).map(row => JSON.parse(row.data) as { type: string; annotation: Annotation });
  }

  annotations(id: string): Annotation[] {
    return this.latestShapes(id).filter(e => e.type !== 'annotation.deleted').map(e => e.annotation);
  }

  annotate(id: string, actorId: string, change: AnnotationChange): AnnotationResult {
    const invalid = validateChange(change);
    if (invalid) return { ok: false, error: invalid };
    return this.db.transaction((): AnnotationResult => {
      const incident = this.active(id);
      const previous = this.latestShapes(id).find(e => e.annotation.id === change.id);
      const old = previous?.annotation;
      if (previous?.type === 'annotation.deleted' || (old?.version ?? 0) !== change.version) {
        return { ok: false, error: 'The map changed. Cancel and reopen the latest version.' };
      }
      if (old && old.creatorId !== actorId && incident.ownerId !== actorId) {
        return { ok: false, error: 'Only the creator or incident owner can change this mark.' };
      }
      const shape = change.shape ?? old!;
      const annotation: Annotation = {
        id: change.id, version: change.version + 1, creatorId: old?.creatorId ?? actorId,
        updatedBy: actorId, updatedAt: Date.now(), label: shape.label.trim(), kind: shape.kind,
        points: shape.points.map(({ latitude, longitude }) => ({ latitude, longitude })),
      };
      const type = !change.shape ? 'annotation.deleted' : old ? 'annotation.updated' : 'annotation.created';
      this.record(id, { type, actorId, annotation }, annotation.updatedAt);
      return { ok: true };
    }).immediate();
  }

  private active(id: string) {
    const incident = this.get(id);
    if (!incident) throw new Error('Unknown incident');
    if (incident.endedAt !== null) throw new Error('Incident closed');
    return incident;
  }

  private addMember(incidentId: string, id: string, name: string, joinedAt: number): Participant {
    const member = { incidentId, id, name: name.trim(), joinedAt, leftAt: null };
    this.db.prepare('INSERT INTO participants VALUES (@incidentId, @id, @name, @joinedAt, @leftAt)').run(member);
    return member;
  }

  // All writers hold an IMMEDIATE transaction so two connections cannot allocate the same sequence.
  private record(incidentId: string, data: IncidentEventData, recordedAt = Date.now()): IncidentEvent {
    // The owner retains authority to close the incident after leaving the live room.
    if (data.type !== 'incident.ended' && data.actorId !== null && !this.db.prepare(
      'SELECT 1 FROM participants WHERE incidentId = ? AND id = ? AND leftAt IS NULL'
    ).get(incidentId, data.actorId)) throw new Error('Active participant required');

    const result = this.db.prepare(`
      INSERT INTO incident_events (incidentId, sequence, recordedAt, data)
      SELECT ?, coalesce(max(sequence), 0) + 1, ?, ? FROM incident_events WHERE incidentId = ?
      RETURNING sequence
    `).get(incidentId, recordedAt, JSON.stringify(data), incidentId) as { sequence: number };
    return { incidentId, sequence: result.sequence, recordedAt, data };
  }
}
