import { liveWindowMs, staleAfterMs, type Freshness, type IncidentDrone, type TelemetrySample } from '@cockpit/protocol';

export function freshness(at: number | undefined, now: number, connected: boolean, available = true): Freshness {
  if (!available) return 'Unavailable';
  if (!connected) return 'Disconnected';
  if (at === undefined || !Number.isFinite(at)) return 'Unavailable';
  const age = now - at;
  if (age > staleAfterMs) return 'Stale';
  if (age > liveWindowMs || age < -liveWindowMs) return 'Delayed';
  return 'Live';
}

export function readingState(drone: IncidentDrone, sample: TelemetrySample | undefined, now: number, offline: boolean) {
  return freshness(sample?.at, now, !offline && drone.connected, drone.available && sample?.value != null);
}

export function battery(drone: IncidentDrone) {
  const value = (drone.samples.battery?.value as { percent?: unknown })?.percent;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function batteryWarning(percent: number | undefined) {
  if (percent === undefined || percent > 20) return '';
  return percent <= 5 ? 'Critical battery' : 'Low battery';
}

// Topic names and nested payload fields are supplied by the simulator.
export function flatten(value: unknown, prefix = ''): [string, string][] {
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length) return entries.flatMap(([k, v]) => flatten(v, prefix ? prefix + '.' + k : k));
  }
  const formatted = typeof value === 'number' && !Number.isInteger(value)
    ? String(Number(value.toFixed(6))) : String(value ?? 'Unavailable');
  return [[prefix || 'Value', formatted]];
}
