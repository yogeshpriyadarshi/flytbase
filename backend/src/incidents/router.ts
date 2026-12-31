import { createHash, createHmac } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { ChatError } from './chat.js';
import type { ChatMessage, RoomDrone, Incident, IncidentRoom, Participant } from '@cockpit/protocol';
import type { IncidentStore } from './store.js';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const invite = (token: string) => createHmac('sha256', token).update('incident-invite-v1').digest('hex');
const reviewKey = (token: string) => createHmac('sha256', token).update('incident-review-v1').digest('hex');
const bearer = (req: Request) => /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') ?? '')?.[1];
const name = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const denied = (res: Response) => res.status(403).json({ error: 'This link or session is invalid.' });
const ended = (res: Response) => res.status(410).json({ error: 'This incident has ended.' });

export function incidentRouter(store: IncidentStore, live?: {
  start(id: string): void;
  drone(id: string, deviceId?: string): RoomDrone | null;
  publishMessage(id: string, message: ChatMessage): void;
  refresh(id: string): void;
  revoke(id: string, memberId?: string): void;
}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // A fresh browser-generated 256-bit secret doubles as a retry key. Never accept actor IDs from the body.
  router.post('/', (req, res) => {
    const token = bearer(req);
    if (!token) return denied(res);
    const title = name(req.body?.name, 120);
    const owner = name(req.body?.ownerName, 60);
    if (!title || !owner) return res.status(400).json({ error: 'Enter an incident name and your name.' });
    const existing = store.session(hash(token));
    if (existing) {
      const incident = store.get(existing.incidentId)!;
      if (incident.ownerId !== existing.id || existing.leftAt !== null) return denied(res);
      return res.json({ id: incident.id });
    }
    const incident = store.startSession(title, owner, hash(token), hash(invite(token)));
    live?.start(incident.id);
    return res.status(201).json({ id: incident.id });
  });

  router.post('/:id/join', (req, res) => {
    const { id } = req.params;
    const token = bearer(req);
    const invitation = req.body?.invitation;
    if (!token || typeof invitation !== 'string' || !store.invited(id, hash(invitation))) return denied(res);
    if (store.get(id)?.endedAt !== null) return ended(res);
    const guest = name(req.body?.name, 60);
    if (!guest) return res.status(400).json({ error: 'Enter your name.' });
    const existing = store.session(hash(token));
    if (existing) {
      if (existing.incidentId !== id || existing.leftAt !== null) return denied(res);
      return res.json({ id });
    }
    store.joinSession(id, guest, hash(token));
    live?.refresh(id);
    return res.status(201).json({ id });
  });

  function authorized(action: (res: Response, incident: Incident, member: Participant, token: string, req: Request) => void,
    allowDepartedOwner = false) {
    return (req: Request, res: Response) => {
      const token = bearer(req);
      const member = token && store.session(hash(token));
      if (!token || !member || member.incidentId !== req.params.id) return denied(res);
      const incident = store.get(member.incidentId)!;
      if (incident.endedAt !== null) return ended(res);
      if (member.leftAt !== null && !(allowDepartedOwner && incident.ownerId === member.id)) return denied(res);
      action(res, incident, member, token, req);
    };
  }

  router.get('/:id', authorized((res, incident, member, token) => {
    const room: IncidentRoom = {
      incident, selfId: member.id, participants: store.participants(incident.id),
      reviewKey: incident.ownerId === member.id ? reviewKey(token) : undefined,
      invitation: incident.ownerId === member.id ? invite(token) : undefined,
    };
    res.json(room);
  }));
  function publish(res: Response, id: string, write: () => ChatMessage) {
    try {
      const message = write();
      live?.publishMessage(id, message);
      res.json(message);
    } catch (error) {
      if (error instanceof ChatError) return res.status(400).json({ error: error.message });
      throw error;
    }
  }

  router.get('/:id/messages', authorized((res, incident, member, _token, req) => {
    const after = Number(req.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) return res.sendStatus(400);
    res.json(store.chatUpdates(incident.id, member.id, after));
  }));

  router.post('/:id/messages', authorized((res, incident, member, _token, req) => {
    publish(res, incident.id, () => store.sendMessage(incident.id, member.id, req.body, live?.drone(incident.id, req.body?.context?.deviceId) ?? null));
  }));
  router.post('/:id/messages/:sequence/ack', authorized((res, incident, member, _token, req) => {
    publish(res, incident.id, () => store.acknowledge(incident.id, member.id, Number(req.params.sequence)));
  }));
  function activity(res: Response, incident: Incident, actorId: string, req: Request) {
    const after = Number(req.query.after ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) return res.sendStatus(400);
    res.json(store.timeline(incident, actorId, after));
  }
  function download(res: Response, incident: Incident, actorId: string, req: Request) {
    const bytes = store.attachment(incident.id, actorId, Number(req.params.sequence));
    if (!bytes) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff').attachment().type('application/octet-stream').send(bytes);
  }
  function review(action: typeof activity) {
    return (req: Request, res: Response) => {
      const token = bearer(req);
      const incident = store.get(String(req.params.id));
      if (!token || !incident?.endedAt || !store.canReview(incident.id, hash(token))) return denied(res);
      action(res, incident, incident.ownerId, req);
    };
  }
  router.get('/:id/activity', authorized((res, incident, member, _, req) => activity(res, incident, member.id, req)));
  router.get('/:id/messages/:sequence/file', authorized((res, incident, member, _, req) => download(res, incident, member.id, req)));
  router.get('/:id/review', review(activity));
  router.get('/:id/review/messages/:sequence/file', review(download));

  router.post('/:id/leave', authorized((res, incident, member) => {
    store.leave(incident.id, member.id);
    live?.revoke(incident.id, member.id);
    res.sendStatus(204);
  }));
  router.post('/:id/end', authorized((res, incident, member, token) => {
    if (incident.ownerId !== member.id) return denied(res);
    store.end(incident.id, member.id, hash(reviewKey(token)));
    live?.revoke(incident.id);
    res.sendStatus(204);
  }, true));
  return router;
}
