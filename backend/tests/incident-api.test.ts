import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { IncidentStore } from '../src/incidents/store';
import { incidentRouter } from '../src/incidents/router';

const secret = () => 'Bearer ' + randomBytes(32).toString('hex');
const owner = secret();
const guest = secret();
let store: IncidentStore;
let api: ReturnType<typeof request>;
let url: string;
let invitation: string;
const create = { name: 'Warehouse', ownerName: 'Owner' };

beforeEach(async () => {
  store = new IncidentStore(':memory:');
  api = request(express().use(express.json()).use('/api/incidents', incidentRouter(store)));
  const result = await api.post('/api/incidents').set('Authorization', owner).send(create).expect(201);
  url = '/api/incidents/' + result.body.id;
  const room = await api.get(url).set('Authorization', owner).expect(200);
  invitation = room.body.invitation;
  expect(invitation).toMatch(/^[a-f0-9]{64}$/);
});
afterEach(() => store.close());

it('retries creation and joining without duplicate records, then revokes a departing guest', async () => {
  const retry = await api.post('/api/incidents').set('Authorization', owner).send(create).expect(200);
  expect(url).toContain(retry.body.id);
  for (const status of [201, 200]) {
    await api.post(url + '/join').set('Authorization', guest).send({ invitation, name: 'Guest' }).expect(status);
  }
  const room = await api.get(url).set('Authorization', guest).expect(200);
  expect(room.body.invitation).toBeUndefined();
  expect(room.body.participants).toHaveLength(2);
  await api.post(url + '/end').set('Authorization', guest).send({ actorId: room.body.incident.ownerId }).expect(403);
  await api.post(url + '/leave').set('Authorization', guest).expect(204);
  await api.get(url).set('Authorization', guest).expect(403);
  const result = await api.get(url).set('Authorization', owner).expect(200);
  expect(result.body.participants[1].leftAt).toEqual(expect.any(Number));
});

it('rejects missing credentials, other incidents, malformed names and leaked IDs', async () => {
  await api.get(url).expect(403);
  await api.get(url).set('Authorization', 'Bearer ' + invitation).expect(403);
  await api.post(url + '/join').set('Authorization', guest).send({ name: 'Guest' }).expect(403);
  await api.post(url + '/join').set('Authorization', guest).send({ invitation, name: '  ' }).expect(400);
  const other = await api.post('/api/incidents').set('Authorization', secret()).send(create).expect(201);
  const target = '/api/incidents/' + other.body.id;
  await api.get(target).set('Authorization', owner).expect(403);
  await api.post(target + '/join').set('Authorization', guest).send({ invitation, name: 'Guest' }).expect(403);
});

it('allows a departed owner to close, cutting off current members and invitations', async () => {
  await api.post(url + '/join').set('Authorization', guest).send({ invitation, name: 'Guest' }).expect(201);
  await api.post(url + '/leave').set('Authorization', owner).expect(204);
  await api.get(url).set('Authorization', owner).expect(403);
  await api.post(url + '/end').set('Authorization', owner).expect(204);
  await api.get(url).set('Authorization', guest).expect(410);
  await api.post(url + '/join').set('Authorization', secret()).send({ invitation, name: 'Late' }).expect(410);
});
