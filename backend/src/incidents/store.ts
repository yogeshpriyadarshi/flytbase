import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { ChatContent, ChatDraft, ChatMessage, RoomDrone, SharedLocation } from '@cockpit/protocol';
import { ChatError, readAttachment, visibleTo } from './chat.js';
import type { Annotation, AnnotationChange, AnnotationResult, Incident, IncidentActivity, IncidentEvent, IncidentEventData, Participant } from '@cockpit/protocol';
import { validateChange } from './annotations.js';
import { accessSchema, chatSchema, schema } from './schema.js';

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
        if (version === 0 || version === 1 || version === 2) db.exec(chatSchema);
        else if (version !== 3) throw new Error('Unsupported incident database version');
        db.exec(`CREATE TABLE IF NOT EXISTS incident_reviews (
          incidentId TEXT PRIMARY KEY REFERENCES incidents(id), tokenHash TEXT NOT NULL
        )`);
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

  droneIds(id: string): string[] {
    const row = this.db.prepare<[string], { data: string }>(`
      SELECT data FROM incident_events WHERE incidentId = ?
      AND json_extract(data, '$.type') IN ('incident.started', 'fleet.assigned')
      ORDER BY sequence DESC LIMIT 1
    `).get(id);
    return row ? JSON.parse(row.data).droneIds ?? ['drone-1'] : [];
  }

  assignDrones(id: string, actorId: string, droneIds: string[]) {
    this.db.transaction(() => {
      if (this.active(id).ownerId !== actorId) throw new Error('Owner required');
      this.record(id, { type: 'fleet.assigned', actorId, droneIds });
    }).immediate();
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

  openIds() {
    return this.db.prepare<[], { id: string }>('SELECT id FROM incidents WHERE endedAt IS NULL').all().map(r => r.id);
  }

  canReview(id: string, tokenHash: string) {
    return !!this.db.prepare('SELECT 1 FROM incident_reviews WHERE incidentId = ? AND tokenHash = ?').get(id, tokenHash);
  }

  timeline(incident: Incident, actorId: string, after: number) {
    const rows = this.history(incident.id, after, 500);
    const visible = new Map<number, boolean>();
    const events = rows.filter(({ sequence, data }) => {
      if (data.type === 'chat.sent') {
        const allowed = visibleTo(data.content, actorId);
        visible.set(sequence, allowed);
        return allowed;
      }
      if (data.type !== 'chat.acknowledged') return true;
      // The original message can be on an earlier page.
      const known = visible.get(data.messageSequence);
      if (known !== undefined) return known;
      const original = this.history(incident.id, data.messageSequence - 1, 1)[0]?.data;
      return original?.type === 'chat.sent' && visibleTo(original.content, actorId);
    });
    return { incident, participants: this.participants(incident.id), events,
      cursor: rows.at(-1)?.sequence ?? after, more: rows.length === 500 };
  }

  history(id: string, after = 0, limit = -1): IncidentEvent[] {
    type Row = Omit<IncidentEvent, 'data'> & { data: string };
    return this.db.prepare<[string, number, number], Row>(`
      SELECT incidentId, sequence, recordedAt, data FROM incident_events
      WHERE incidentId = ? AND sequence > ? ORDER BY sequence LIMIT ?
    `).all(id, after, limit).map(row => ({ ...row, data: JSON.parse(row.data) }));
  }

  create(name: string, ownerName: string): Incident {
    return this.db.transaction(() => {
      const incident: Incident = {
        id: randomUUID(), name: name.trim(), ownerId: randomUUID(), startedAt: Date.now(), endedAt: null,
      };
      this.db.prepare('INSERT INTO incidents VALUES (@id, @name, @ownerId, @startedAt, @endedAt)').run(incident);
      this.addMember(incident.id, incident.ownerId, ownerName, incident.startedAt);
      this.record(incident.id, { type: 'incident.started', actorId: incident.ownerId, name: incident.name,
        droneIds: ['drone-1', 'drone-2', 'drone-3', 'drone-4'] }, incident.startedAt);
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

  end(id: string, actorId: string, reviewHash?: string) {
    return this.db.transaction(() => {
      if (this.active(id).ownerId !== actorId) throw new Error('Owner required');
      if (reviewHash) this.db.prepare('INSERT INTO incident_reviews VALUES (?, ?)').run(id, reviewHash);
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

  private chatLog(id: string, sequence?: number) {
    const rows = this.db.prepare<[string, number | null, number | null, number | null], { sequence: number; recordedAt: number; data: string }>(`
      SELECT sequence, recordedAt, data FROM incident_events WHERE incidentId = ?
      AND json_extract(data, '$.type') IN ('chat.sent', 'chat.acknowledged')
      AND (? IS NULL OR sequence = ? OR json_extract(data, '$.messageSequence') = ?)
      ORDER BY sequence
    `).all(id, sequence ?? null, sequence ?? null, sequence ?? null);
    const messages = new Map<number, ChatMessage>();
    for (const row of rows) {
      const data: IncidentEventData = JSON.parse(row.data);
      if (data.type === 'chat.sent') {
        messages.set(row.sequence, { ...data.content, sequence: row.sequence, sentAt: row.recordedAt, acknowledgements: [] });
      } else if (data.type === 'chat.acknowledged') {
        messages.get(data.messageSequence)?.acknowledgements.push({ actorId: data.actorId, recordedAt: row.recordedAt });
      }
    }
    return messages;
  }

  // Return changed conversations, including receipts for older messages.
  chatUpdates(id: string, actorId: string, after: number) {
    const changes = this.db.prepare<[string, number], { sequence: number; original: number }>(`
      SELECT sequence, coalesce(json_extract(data, '$.messageSequence'), sequence) AS original
      FROM incident_events WHERE incidentId = ? AND sequence > ?
      AND json_extract(data, '$.type') IN ('chat.sent', 'chat.acknowledged')
      ORDER BY sequence
    `).all(id, after);
    const changed = new Set(changes.map(row => row.original));
    const messages = changed.size ? this.messages(id, actorId).filter(m => changed.has(m.sequence)) : [];
    return { messages, cursor: changes.at(-1)?.sequence ?? after, participants: this.participants(id) };
  }

  messages(id: string, actorId: string) {
    return [...this.chatLog(id).values()].filter(m => visibleTo(m, actorId));
  }

  private context(id: string, actorId: string, ref: ChatDraft['context'], drone: RoomDrone | null): SharedLocation | undefined {
    if (ref === undefined) return;
    if (ref?.kind === 'location') {
      const point = this.lastLocation(id, actorId);
      if (point) return { ...point, label: 'Shared position' };
    } else if (ref?.kind === 'drone' && drone && Date.now() - drone.timestamp <= 5000) {
      return { label: drone.name ?? 'Drone 1', latitude: drone.latitude, longitude: drone.longitude, recordedAt: drone.timestamp };
    } else if (ref?.kind === 'annotation') {
      const mark = this.annotations(id).find(a => a.id === ref.id && a.version === ref.version);
      if (mark) return { ...mark.points[0], label: mark.label, annotation: mark, recordedAt: mark.updatedAt };
    }
    throw new ChatError('The location changed or is unavailable. Choose it again.');
  }

  sendMessage(id: string, actorId: string, draft: ChatDraft, drone: RoomDrone | null = null): ChatMessage {
    if (typeof draft?.requestId !== 'string' || !/^[a-f0-9]{64}$/.test(draft.requestId)
      || typeof draft.text !== 'string' || draft.text.length > 2000 || typeof draft.emergency !== 'boolean') {
      throw new ChatError('Use a message of up to 2,000 characters.');
    }
    const digest = createHash('sha256').update(JSON.stringify(draft)).digest('hex');
    return this.db.transaction(() => {
      this.active(id);
      const prior = this.db.prepare<[string, string, string], { digest: string; sequence: number }>(
        'SELECT digest, sequence FROM chat_submissions WHERE incidentId = ? AND actorId = ? AND requestId = ?'
      ).get(id, actorId, draft.requestId);
      if (prior) {
        if (prior.digest !== digest) throw new ChatError('The original message was already sent. Review the conversation.');
        return this.chatLog(id, prior.sequence).get(prior.sequence)!;
      }
      const everyone = draft.recipients === 'everyone';
      const eligible = this.participants(id).filter(p => p.leftAt === null && p.id !== actorId).map(p => p.id);
      const recipients = Array.isArray(draft.recipients) ? [...new Set(draft.recipients)] : [];
      if (!everyone && (!recipients.length || recipients.some(r => !eligible.includes(r)))) {
        throw new ChatError('Select participants who are still in this incident.');
      }
      const text = draft.text.trim();
      if (draft.emergency && (!everyone || !text)) throw new ChatError('An emergency needs text and must go to everyone.');
      const bytes = readAttachment(draft.file);
      const location = this.context(id, actorId, draft.context, drone);
      if (!text && !location && !bytes) throw new ChatError('Add text, a location or a file.');
      const content: ChatContent = {
        senderId: actorId, text, public: everyone, recipients: everyone ? eligible : recipients,
        emergency: draft.emergency, location,
        file: bytes && draft.file ? { name: draft.file.name, type: draft.file.type, size: bytes.length } : undefined,
      };
      const event = this.record(id, { type: 'chat.sent', actorId, content });
      this.db.prepare('INSERT INTO chat_submissions VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, actorId, draft.requestId, digest, event.sequence, bytes ?? null);
      return { ...content, sequence: event.sequence, sentAt: event.recordedAt, acknowledgements: [] };
    }).immediate();
  }

  acknowledge(id: string, actorId: string, sequence: number): ChatMessage {
    return this.db.transaction(() => {
      this.active(id);
      const message = this.chatLog(id, sequence).get(sequence);
      if (!message?.recipients.includes(actorId)) throw new ChatError('Acknowledgement unavailable.');
      if (!message.acknowledgements.some(a => a.actorId === actorId)) {
        const event = this.record(id, { type: 'chat.acknowledged', actorId, messageSequence: sequence });
        message.acknowledgements.push({ actorId, recordedAt: event.recordedAt });
      }
      return message;
    }).immediate();
  }

  attachment(id: string, actorId: string, sequence: number) {
    const message = this.chatLog(id, sequence).get(sequence);
    if (!message?.file || !visibleTo(message, actorId)) return;
    return this.db.prepare<[string, number], { attachment: Buffer }>(
      'SELECT attachment FROM chat_submissions WHERE incidentId = ? AND sequence = ?'
    ).get(id, sequence)?.attachment;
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
