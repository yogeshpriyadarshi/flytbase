import { it, expect } from 'vitest';
import { Fleet } from '../src/incidents/fleet';

const inventory = { topic: 'devices', payload: [{ id: 'drone-1', type: 'drone', name: 'Scout' }] };
const prefix = 'flytbase/drone-1/telemetry/';

it('retains independent timestamps and unknown fields, rejecting delayed older samples', () => {
  const fleet = new Fleet('flytbase');
  fleet.connected = true;
  fleet.ingest(inventory, 10);
  fleet.ingest({ topic: prefix + 'battery', payload: { percent: 11, custom: 37 } }, 3000);
  fleet.ingest({ topic: prefix + 'battery', payload: { percent: 94 } }, 2000);
  fleet.ingest({ topic: prefix + 'payload_temp', payload: { degrees: 40 } }, 4000);
  fleet.ingest({ topic: 'other/drone-1/telemetry/private', payload: 'no' }, 5000);
  const drone = fleet.device('drone-1');
  expect(drone.samples).toEqual({
    battery: { at: 3000, value: { percent: 11, custom: 37 } },
    payload_temp: { at: 4000, value: { degrees: 40 } },
  });
  fleet.connected = false;
  expect(fleet.device('drone-1')).toMatchObject({ connected: false, samples: drone.samples });
});

it('keeps early video announcements, handles source loss and clears removed devices', () => {
  const fleet = new Fleet('flytbase');
  fleet.connected = true;
  fleet.ingest({ topic: prefix + 'video', payload: { enabled: true, url: '/cam' } }, 1);
  fleet.ingest(inventory, 2);
  fleet.ingest({ topic: prefix + 'heartbeat', payload: { connected: false } }, 3);
  expect(fleet.device('drone-1')).toMatchObject({ videoUrl: '/cam', connected: false });
  fleet.ingest({ topic: 'devices', payload: [] }, 6);
  fleet.ingest(inventory, 5);
  expect(fleet.device('drone-1')).toMatchObject({ available: false, videoUrl: null, samples: {} });
});
