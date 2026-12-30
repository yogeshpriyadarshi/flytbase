import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react';
import type { Annotation, IncidentEvent, IncidentTimeline, MapPoint, RoomDrone } from '@cockpit/protocol';
import type { ResponseMarker } from '../components/ResponseMap';
import { AccessError, requestRoom } from '../api/incidents';
import { Attachment } from './Chat';
import './timeline.css';

const ResponseMap = lazy(() => import('../components/ResponseMap').then(m => ({ default: m.ResponseMap })));
const stamp = (ms: number) => new Date(ms).toLocaleString();
const coords = (p: MapPoint) => p.latitude.toFixed(5) + ', ' + p.longitude.toFixed(5);
const groups = ['Highlights', 'All events', 'Team', 'Messages', 'Map', 'Drones', 'Simulator'] as const;

function describe({ data: d }: IncidentEvent, name: (id: string) => string) {
  const who = d.actorId ? name(d.actorId) : '';
  switch (d.type) {
    case 'incident.started': return who + ' started the incident · ' + (d.droneIds ?? ['drone-1']).join(', ');
    case 'incident.ended': return who + ' ended the incident';
    case 'participant.joined': return who + ' joined';
    case 'participant.left': return who + ' left';
    case 'participant.connected': return who + ' connected';
    case 'participant.disconnected': return who + ' disconnected';
    case 'participant.location': return who + ' moved to ' + coords(d);
    case 'fleet.assigned': return who + ' assigned ' + d.droneIds.join(', ');
    case 'simulator.event': return d.description;
    case 'annotation.created':
    case 'annotation.updated':
    case 'annotation.deleted': return who + ' ' + d.type.split('.')[1] + ' ' + d.annotation.kind + ' · ' + d.annotation.label + ' (v' + d.annotation.version + ')';
    case 'chat.acknowledged': return who + ' acknowledged message #' + d.messageSequence;
    case 'chat.sent': {
      const m = d.content;
      return [m.emergency && 'Emergency', who + ' → ' + (m.public ? 'Everyone' : m.recipients.map(name).join(', ')),
        m.text, m.file?.name, m.location && m.location.label + ' · ' + coords(m.location) + ' at ' + stamp(m.location.recordedAt)]
        .filter(Boolean).join(' · ');
    }
    case 'drone.telemetry': {
      const f = d.fields;
      const p = f.position as RoomDrone | undefined;
      return [f.name || d.deviceId, !f.available ? 'Unavailable' : f.connected ? 'Connected' : 'Disconnected',
        f.flight, f.battery != null && f.battery + '% battery', f.video ? 'Video enabled' : 'Video off',
        p && coords(p) + ' · ' + p.height + ' m at ' + stamp(p.timestamp)].filter(Boolean).join(' · ');
    }
  }
}

function indexEvents(log: IncidentTimeline) {
  const names = new Map(log.participants.map(p => [p.id, p.name]));
  const name = (id: string) => names.get(id) ?? id;
  const states = new Map<string, string>();
  return log.events.map((event, index) => {
    const d = event.data;
    const group = d.type.startsWith('chat.') ? 'Messages' : d.type.startsWith('annotation.') ? 'Map'
      : d.type === 'simulator.event' ? 'Simulator' : (d.type === 'fleet.assigned' || d.type === 'drone.telemetry') ? 'Drones' : 'Team';
    let highlight = d.type !== 'participant.location';
    if (d.type === 'drone.telemetry') {
      const { connected, available, video, flight, battery } = d.fields;
      const state = JSON.stringify([connected, available, video, flight, Number(battery) <= 20, Number(battery) <= 5]);
      highlight = states.get(d.deviceId) !== state;
      states.set(d.deviceId, state);
    }
    return { event, index, group, highlight, text: describe(event, name) };
  });
}

const Playback = memo(function Playback({ log, index }: { log: IncidentTimeline; index: number }) {
  const markers = new Map<string, ResponseMarker>();
  const marks = new Map<string, Annotation>();
  const names = new Map(log.participants.map(p => [p.id, p.name]));
  const offline = new Set<string>();
  for (const { data: d } of log.events.slice(0, index + 1)) {
    if (d.type === 'participant.connected') offline.delete(d.actorId);
    if (d.type === 'participant.disconnected') offline.add(d.actorId);
    if (d.type === 'participant.location') markers.set(d.actorId, {
      ...d, id: d.actorId, color: '#008471', label: names.get(d.actorId) ?? d.actorId,
    });
    if (d.type === 'participant.left') markers.delete(d.actorId);
    if ('annotation' in d) {
      if (d.type === 'annotation.deleted') marks.delete(d.annotation.id);
      else marks.set(d.annotation.id, d.annotation);
    }
    if (d.type === 'fleet.assigned') {
      for (const id of markers.keys()) if (!names.has(id) && !d.droneIds.includes(id)) markers.delete(id);
    }
    if (d.type === 'drone.telemetry') {
      const p = d.fields.position as RoomDrone | undefined;
      if (p) markers.set(d.deviceId, { ...p, id: d.deviceId, label: String(d.fields.name ?? d.deviceId), color: '#ff622e' });
      else markers.delete(d.deviceId);
      if (d.fields.connected) offline.delete(d.deviceId);
      else offline.add(d.deviceId);
    }
  }
  const selected = log.events[index].data;
  const shared = selected.type === 'chat.sent' ? selected.content.location : undefined;
  if (shared && !shared.annotation) markers.set('shared', { ...shared, id: 'shared', label: shared.label, color: '#ec3996' });
  const focus = shared ?? (selected.type === 'participant.location' ? selected
    : selected.type === 'drone.telemetry' ? markers.get(selected.deviceId) : undefined);
  return <Suspense fallback="Loading map…">
    <ResponseMap moving={false} onMove={() => {}} annotations={[...marks.values()]} focus={focus}
      zoomTo={'annotation' in selected ? selected.annotation : shared?.annotation}
      snapshot={shared?.annotation ?? (selected.type === 'annotation.deleted' ? selected.annotation : undefined)}
      markers={[...markers.values()].map(m => offline.has(m.id) ? { ...m, color: '#79889b', label: m.label + ' · Last known' } : m)}/>
  </Suspense>;
});

export function Timeline({ id, token, review = false }: { id: string; token: string; review?: boolean }) {
  const [log, setLog] = useState<IncidentTimeline>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<string>('Highlights');
  const [query, setQuery] = useState('');
  const [selected, select] = useState<number>();
  const [limit, setLimit] = useState(60);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let after = 0;
    async function load() {
      try {
        const page = await requestRoom<IncidentTimeline>('/' + id + (review ? '/review' : '/activity') + '?after=' + after, token);
        if (stopped) return;
        setError('');
        if (!after || page.cursor !== after) {
          setLog(last => last ? { ...page, events: last.events.concat(page.events) } : page);
        }
        after = page.cursor;
        if (page.more || !review) timer = setTimeout(load, page.more ? 0 : 2500);
      } catch (e) {
        if (stopped) return;
        if (e instanceof AccessError && [403, 410].includes(e.status)) {
          setLog(undefined);
          setError(review ? 'Open the full private review link from the owner.' : e.message);
        } else {
          setError('Unable to refresh history. Retrying…');
          timer = setTimeout(load, 3000);
        }
      }
    }
    load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [id, token, review]);
  const rows = useMemo(() => log ? indexEvents(log) : [], [log]);
  const matches = useMemo(() => rows.filter(row => (filter === 'All events' || filter === row.group || (filter === 'Highlights' && row.highlight))
    && ('#' + row.event.sequence + ' ' + row.text).toLowerCase().includes(query.trim().toLowerCase())).reverse(), [rows, query, filter]);
  const active = rows[selected ?? rows.length - 1];
  return <section className="timeline" aria-label="Incident timeline">
    {error && <p role="alert">{error}</p>}
    {!log && !error && <p>Loading activity…</p>}
    {log && active && <>
      <div className="kicker">{review ? 'Read-only review' : 'Catch up'} · {log.more ? 'Loading history…' : rows.length + ' visible events'}</div>
      {review && <h1>{log.incident.name}</h1>}
      <div>Started {stamp(log.incident.startedAt)} {log.incident.endedAt && ' · Ended ' + stamp(log.incident.endedAt)}</div>
      <details><summary>{log.participants.length} participants · Attendance</summary>
        {log.participants.map(p => <div key={p.id}><strong>{p.name}</strong> {p.id === log.incident.ownerId && '(owner)'} · {stamp(p.joinedAt)} – {p.leftAt ? stamp(p.leftAt) : 'In room'}</div>)}
      </details>
      <div className="history-grid">
        <div>
          <div className="history-tools">
            <select aria-label="Activity type" value={filter} onChange={e => { setFilter(e.target.value); setLimit(60); }}>
              {groups.map(g => <option key={g}>{g}</option>)}
            </select>
            <input type="search" aria-label="Search history" placeholder="Search events or #…" value={query} onChange={e => { setQuery(e.target.value); setLimit(60); }}/>
          </div>
          <div className="history-list">
            {!matches.length && <p>No matching events</p>}
            {matches.slice(0, limit).map(({ event, index, text }) =>
              <div key={event.sequence}>
                <button aria-pressed={index === active.index} onClick={() => select(index)}>
                  <time>#{event.sequence} · {stamp(event.recordedAt)}</time>{text}
                </button>
                {event.data.type === 'chat.sent' && event.data.content.file &&
                  <Attachment id={id} token={token} review={review} message={{ ...event.data.content, sequence: event.sequence }}/>}
              </div>)}
            {matches.length > limit && <button onClick={() => setLimit(limit + 60)}>Show older events</button>}
          </div>
        </div>
        <div>
          <div className="history-tools">
            <strong>#{active.event.sequence} · {stamp(active.event.recordedAt)}</strong>
            <button onClick={() => select(undefined)}>Latest</button>
          </div>
          <input type="range" aria-label="Historical map event" min={0} max={rows.length - 1} value={active.index}
            onChange={e => select(Number(e.target.value))}/>
          <Playback log={log} index={active.index}/>
          <div className="history-caption">{active.text}</div>
        </div>
      </div>
      <small>Newest first. Select an event to see recorded positions and map changes. Highlights skip routine movement and battery updates.</small>
    </>}
  </section>;
}
