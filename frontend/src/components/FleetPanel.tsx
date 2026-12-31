import { useEffect, useState } from 'react';
import type { DeviceInfo, FleetSnapshot, IncidentDrone } from '@cockpit/protocol';
import { battery, batteryWarning, flatten, freshness, readingState } from './freshness';
import { IncidentVideo } from './IncidentVideo';
import './fleet.css';

interface Props {
  fleet: FleetSnapshot;
  catalog: Pick<DeviceInfo, 'id' | 'name'>[];
  selected?: IncidentDrone;
  select: (drone: IncidentDrone) => void;
  owner: boolean;
  assign: (ids: string[]) => Promise<boolean>;
  offline: boolean;
  now: number;
}

function Status({ drone, topic, now, offline }: { drone: IncidentDrone; topic: string; now: number; offline: boolean }) {
  const sample = drone.samples[topic];
  const state = readingState(drone, sample, now, offline);
  return <span className="sample-state">
    {sample && <time title={new Date(sample.at).toLocaleString()}>{Math.max(0, Math.floor((now - sample.at) / 1000))}s ago</time>}
    <b data-fresh={state}>{state}</b>
  </span>;
}

type Connection = EventTarget & { saveData?: boolean; effectiveType?: string; downlink?: number };

function useLimitedNetwork() {
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  const limited = () => !!connection?.saveData || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType ?? '')
    || (connection?.downlink !== undefined && connection.downlink < 1.5);
  const [slow, setSlow] = useState(limited);
  useEffect(() => {
    const update = () => setSlow(limited());
    connection?.addEventListener?.('change', update);
    return () => connection?.removeEventListener?.('change', update);
  }, [connection]);
  return slow;
}

function DroneDetails({ drone, now, offline, select, paused }: Pick<Props, 'now' | 'offline' | 'select'> & { drone: IncidentDrone; paused: boolean }) {
  const position = drone.position;
  const percent = battery(drone);
  const flight = (drone.samples.flight_status?.value as {flight_status?: string})?.flight_status;
  const alert = drone.samples.alerts?.value as {message?: string} | undefined;
  const positionState = freshness(position?.timestamp, now, drone.connected && !offline, !!position && drone.available);
  return <div className="drone-details">
    {paused ? <div className="video-paused">Video paused to save data. Alerts and telemetry stay on.</div>
      : <IncidentVideo key={drone.id + drone.videoUrl + offline} url={drone.videoUrl} name={drone.name} offline={offline}/>}
    <div className="flight-data">
      <div className="flight-stat"><strong>{typeof flight === 'string' ? flight.replaceAll('_', ' ') : 'Flight status'}</strong>
        <Status drone={drone} topic="flight_status" now={now} offline={offline}/></div>
      <div className="flight-stat"><strong>{percent === undefined ? 'Battery' : percent + '% battery'}</strong>
        <Status drone={drone} topic="battery" now={now} offline={offline}/></div>
      <div className="flight-stat"><strong>Position</strong><b data-fresh={positionState}>{positionState}</b></div>
      {position && <button className="drone-locate" onClick={() => select(drone)}>
        {position.latitude.toFixed(5)}, {position.longitude.toFixed(5)} ↗
        {Number.isFinite(position.height) && ' · ' + position.height.toFixed(1) + ' m'}
      </button>}
      {typeof alert?.message === 'string' && <div className="last-alert">
        <strong>Last alert</strong> · {new Date(drone.samples.alerts.at).toLocaleTimeString()}<br/>{alert.message}
      </div>}
    </div>
    <div className="sample-groups">
      <h2>Telemetry</h2>
      {Object.entries(drone.samples).sort(([a], [b]) => a.localeCompare(b)).map(([topic, sample]) =>
        <details key={topic}>
          <summary>{topic.replaceAll('_', ' ')} <Status drone={drone} topic={topic} now={now} offline={offline}/></summary>
          <dl>{flatten(sample.value).map(([field, value], index) => <div key={index}>
            <dt>{field.replaceAll('_', ' ')}</dt><dd>{value}</dd>
          </div>)}</dl>
        </details>)}
      {!Object.keys(drone.samples).length && <small>Telemetry unavailable</small>}
    </div>
  </div>;
}

export function FleetPanel({ fleet, catalog, selected, select, owner, assign, offline, now }: Props) {
  const limited = useLimitedNetwork();
  const [video, setVideo] = useState(() => sessionStorage.getItem('incident-video-mode') ?? 'auto');
  const paused = video === 'off' || (video === 'auto' && limited);
  const [editing, setEditing] = useState<string[]>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const options = new Map([...fleet.drones, ...catalog].map(d => [d.id, d.name]));
  return <section className="fleet" aria-label="Incident drones">
    <div className="fleet-heading">
      <strong>Drones · {fleet.drones.length}</strong>
      {owner && <button onClick={() => {
        setEditing(editing ? undefined : fleet.drones.map(d => d.id));
        setError(false);
      }} disabled={working}>{editing ? 'Cancel' : 'Manage'}</button>}
    </div>
    {editing && <div className="assignment">
      {[...options].map(([id, name]) => <label key={id}>
        <input type="checkbox" checked={editing.includes(id)} disabled={working} onChange={e =>
          setEditing(e.target.checked ? [...editing, id] : editing.filter(key => key !== id))}/>{name}
      </label>)}
      <button className="primary" disabled={offline || working || !editing.length} onClick={async () => {
        setWorking(true);
        const ok = await assign(editing);
        setWorking(false);
        setError(!ok);
        if (ok) setEditing(undefined);
      }}>Apply to incident</button>
      {error && <p role="alert">Assignment unconfirmed. Check the list and retry.</p>}
    </div>}
    {!fleet.simulatorConnected && <div className="source-note">Simulator disconnected</div>}
    <div className="fleet-list">
      {fleet.drones.map(d => {
        const state = freshness(d.position?.timestamp, now, !offline && d.connected, d.available && !!d.position);
        const percent = battery(d);
        return <button key={d.id} aria-pressed={selected?.id === d.id} onClick={() => select(d)}>
          <strong>{d.name}</strong><b data-fresh={state}>{state}</b>
          {percent !== undefined && <span>{percent}% · {readingState(d, d.samples.battery, now, offline)}</span>}
        </button>;
      })}
    </div>
    {fleet.drones.map(d => {
      const warning = batteryWarning(battery(d));
      if (!warning) return null;
      const state = readingState(d, d.samples.battery, now, offline);
      return <div role="alert" key={d.id} className="battery-warning">
        {d.name} · {warning} · {battery(d)}% ({state})
      </div>;
    })}
    <label className="video-mode">Camera
      <select value={video} onChange={e => {
        setVideo(e.target.value);
        sessionStorage.setItem('incident-video-mode', e.target.value);
      }}>
        <option value="auto">Auto · network</option>
        <option value="off">Pause video</option>
        <option value="on">Play video</option>
      </select>
    </label>
    {selected && <DroneDetails paused={paused} key={selected.id} drone={selected} select={select} now={now} offline={offline}/>}
  </section>;
}
