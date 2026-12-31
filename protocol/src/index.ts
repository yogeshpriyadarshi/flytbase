export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute;

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
}

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

// Incident timestamps are Unix milliseconds. Sequence is local to one incident.
export interface Incident {
  id: string;
  name: string;
  ownerId: string;
  startedAt: number;
  endedAt: number | null;
}

export interface Participant {
  incidentId: string;
  id: string;
  name: string;
  joinedAt: number;
  leftAt: number | null;
}

export type IncidentActivity =
  | { type: 'participant.connected' | 'participant.disconnected'; actorId: string }
  | { type: 'participant.location'; actorId: string; latitude: number; longitude: number }
  | { type: 'drone.telemetry'; actorId: null; deviceId: string; fields: Record<string, unknown> }
  | { type: 'simulator.event'; actorId: null; description: string };

export type IncidentEventData =
  | IncidentActivity
  | { type: 'chat.sent'; actorId: string; content: ChatContent }
  | { type: 'chat.acknowledged'; actorId: string; messageSequence: number }
  | { type: 'annotation.created' | 'annotation.updated' | 'annotation.deleted'; actorId: string; annotation: Annotation }
  | { type: 'incident.started'; actorId: string; name: string; droneIds?: string[] }
  | { type: 'fleet.assigned'; actorId: string; droneIds: string[] }
  | { type: 'participant.joined'; actorId: string; name: string }
  | { type: 'incident.ended' | 'participant.left'; actorId: string };

export interface IncidentEvent {
  incidentId: string;
  sequence: number;
  recordedAt: number;
  data: IncidentEventData;
}

export interface IncidentRoom {
  incident: Incident;
  selfId: string;
  participants: Participant[];
  invitation?: string;
  reviewKey?: string;
}

export interface IncidentTimeline {
  incident: Incident;
  participants: Participant[];
  events: IncidentEvent[];
  cursor: number;
  more: boolean;
}

export interface MapPoint {
  latitude: number;
  longitude: number;
}

export interface LocatedParticipant extends Participant {
  online: boolean;
  location?: MapPoint & { recordedAt: number };
}

export interface RoomDrone extends MapPoint {
  name?: string;
  timestamp: number;
  height: number;
}

export const SIM_SITE: MapPoint = { latitude: 18.5613, longitude: 73.6944 };

export const annotationKinds = ['pin', 'line', 'area', 'restricted'] as const;
export type AnnotationKind = typeof annotationKinds[number];
export const vertexLimit = 64;
export const minimumVertices: Record<AnnotationKind, number> = { pin: 1, line: 2, area: 3, restricted: 3 };

export interface Shape {
  kind: AnnotationKind;
  label: string;
  points: MapPoint[];
}

export interface Annotation extends Shape {
  id: string;
  version: number;
  creatorId: string;
  updatedBy: string;
  updatedAt: number;
}

export interface AnnotationChange {
  id: string;
  version: number; // zero creates a new shape
  shape: Shape | null; // null removes the current revision
}

export type AnnotationResult = { ok: true } | { ok: false; error: string };

export const attachmentLimit = 5 * 1024 * 1024;
export const attachmentTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain'] as const;

export interface ChatFile {
  name: string;
  type: typeof attachmentTypes[number];
}

export type ChatContext = { kind: 'location' } | { kind: 'drone'; deviceId?: string }
  | { kind: 'annotation'; id: string; version: number };

export interface ChatDraft {
  requestId: string;
  text: string;
  recipients: 'everyone' | string[];
  emergency: boolean;
  context?: ChatContext;
  file?: ChatFile & { base64: string };
}

export interface SharedLocation extends MapPoint {
  label: string;
  recordedAt: number;
  annotation?: Annotation;
}

export interface ChatContent {
  senderId: string;
  text: string;
  public: boolean;
  recipients: string[];
  emergency: boolean;
  location?: SharedLocation;
  file?: ChatFile & { size: number };
}

export interface ChatMessage extends ChatContent {
  sequence: number;
  sentAt: number;
  acknowledgements: { actorId: string; recordedAt: number }[];
}

export interface ChatUpdates {
  cursor: number;
  messages: ChatMessage[];
  participants: Participant[];
}

export type Freshness = 'Live' | 'Delayed' | 'Stale' | 'Disconnected' | 'Unavailable';
export const liveWindowMs = 2000;
export const staleAfterMs = 5000;

export interface TelemetrySample {
  at: number;
  value: unknown;
}

export interface IncidentDrone {
  id: string;
  name: string;
  available: boolean;
  connected: boolean;
  position?: RoomDrone;
  videoUrl: string | null;
  samples: Record<string, TelemetrySample>;
}

export interface FleetSnapshot {
  drones: IncidentDrone[];
  simulatorConnected: boolean;
}
