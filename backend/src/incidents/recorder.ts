import type { IncidentDrone } from '@cockpit/protocol';
import type { IncidentStore } from './store.js';

interface Sample {
  status: string;
  position: string;
  at: number;
}

// Keep only the last comparison per assigned drone. Never archive live stream URLs.
export class Recorder {
  private samples = new Map<string, Map<string, Sample>>();

  constructor(private store: IncidentStore) {}

  forget(id: string) {
    this.samples.delete(id);
  }

  capture(id: string, drones: IncidentDrone[], now = Date.now()) {
    const previous = this.samples.get(id) ?? new Map<string, Sample>();
    this.samples.set(id, previous);
    for (const drone of drones) {
      const { name, available, connected, position, samples } = drone;
      const flight = (samples.flight_status?.value as { flight_status?: string })?.flight_status;
      const battery = (samples.battery?.value as { percent?: number })?.percent;
      const fields = { name, available, connected, video: !!drone.videoUrl, flight,
        battery: typeof battery === 'number' ? Math.round(battery) : undefined };
      const status = JSON.stringify(fields);
      const point = JSON.stringify([position?.latitude, position?.longitude, position?.height]);
      const last = previous.get(drone.id);
      if (last?.status === status && (last.position === point || now - last.at < 2000)) continue;
      this.store.append(id, { type: 'drone.telemetry', actorId: null, deviceId: drone.id,
        fields: { ...fields, position } });
      previous.set(drone.id, { status, position: point, at: now });
    }
  }
}
