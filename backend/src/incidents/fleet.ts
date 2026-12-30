import { DEVICES_TOPIC, parseTopic } from '@cockpit/protocol';
import type { DeviceInfo, FleetSnapshot, IncidentDrone, PublishMessage, TelemetrySample, VideoPayload } from '@cockpit/protocol';

type Device = Pick<DeviceInfo, 'id' | 'name'>;

// Keep the timestamp captured before fault injection, including for topics without a source clock.
export class Fleet {
  private devices = new Map<string, Device>();
  private deviceTime = -1;
  private readings = new Map<string, Map<string, TelemetrySample>>();
  private videos = new Map<string, { url: string | null; at: number }>();
  connected = false;

  constructor(private org: string) {}

  catalog() {
    return [...this.devices.values()];
  }

  ingest(msg: PublishMessage, at: number): 'catalog' | 'video' | 'reading' | undefined {
    if (msg.topic === DEVICES_TOPIC) {
      if (!Array.isArray(msg.payload) || at < this.deviceTime) return;
      this.deviceTime = at;
      const devices = new Map<string, Device>();
      for (const d of msg.payload) {
        if (d?.type === 'drone' && typeof d.id === 'string') devices.set(d.id, { id: d.id, name: d.name || d.id });
      }
      for (const id of this.devices.keys()) {
        if (!devices.has(id)) {
          this.readings.delete(id);
          this.videos.delete(id);
        }
      }
      this.devices = devices;
      return 'catalog';
    }
    const t = parseTopic(msg.topic);
    if (!t || t.orgId !== this.org || !t.attribute) return;
    const { deviceId, attribute } = t;
    if (attribute === 'video') {
      // Video autostart can announce a stream before the simulator sends its inventory.
      const video = msg.payload as VideoPayload;
      if ((this.videos.get(deviceId)?.at ?? -1) > at) return;
      this.videos.set(deviceId, { at, url: video?.enabled && typeof video.url === 'string' ? video.url : null });
      return 'video';
    }
    if (!this.devices.has(deviceId)) return;
    const value = msg.payload;
    const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const timestamp = source.timestamp ?? source.device_heartbeat_timestamp;
    const time = typeof timestamp === 'number' && Number.isFinite(timestamp) ? Math.min(timestamp, at) : at;
    const fields = this.readings.get(deviceId) ?? new Map<string, TelemetrySample>();
    if ((fields.get(attribute)?.at ?? -Infinity) > time) return;
    fields.set(attribute, { at: time, value });
    this.readings.set(deviceId, fields);
    return 'reading';
  }

  snapshot(ids: string[]): FleetSnapshot {
    return { simulatorConnected: this.connected, drones: ids.map(id => this.device(id)) };
  }

  device(id: string): IncidentDrone {
    const device = this.devices.get(id);
    const fields = this.readings.get(id);
    const samples = Object.fromEntries(fields ?? []);
    const heartbeat = samples.heartbeat?.value as { connected?: boolean } | undefined;
    const sample = samples.global_position;
    const p = (sample?.value as { position?: { latitude: number; longitude: number; height: number } })?.position;
    const position = p && Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90
      && Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180
      ? { latitude: p.latitude, longitude: p.longitude, height: p.height, timestamp: sample.at } : undefined;
    return {
      id, name: device?.name ?? id, available: !!device,
      connected: !!device && this.connected && heartbeat?.connected !== false,
      position, samples, videoUrl: device ? this.videos.get(id)?.url ?? null : null,
    };
  }
}
