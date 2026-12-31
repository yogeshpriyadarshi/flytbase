import { lazy, Suspense, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { ResponseMarker } from '../components/ResponseMap';
import { FleetPanel } from '../components/FleetPanel';
import { freshness } from '../components/freshness';
import type { Annotation, AnnotationChange, MapPoint, SharedLocation } from '@cockpit/protocol';
import { AccessError, newSecret, requestRoom } from '../api/incidents';
import { addVertex, AnnotationList, DrawingTools, type Draft } from './Annotations';
import { Chat, Receipt } from './Chat';
import { Timeline } from './Timeline';
import { useLiveRoom } from './useLiveRoom';
import './incidents.css';

const ResponseMap = lazy(() => import('../components/ResponseMap').then(m => ({ default: m.ResponseMap })));

const key = (id: string) => 'incident:' + id;
const message = (e: unknown) => e instanceof AccessError ? e.message : 'Unable to reach the server. Check your connection and try again.';
const path = (id: string) => '/room/' + id;

function Frame({ children }: { children: ReactNode }) {
  return <div className="response">
    <header><Link to="/" className="wordmark">
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
        <path fill="#245df4" d="M1 6h30L18 29l-4-7 6-10H5z"/><path fill="#60a0fc" d="M6 15h10l-5 9z"/>
      </svg>FlytBase</Link><span>Incident Response</span>
    </header>
    <main>{children}</main>
  </div>;
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return <Frame><section className="sheet notice"><h1>{title}</h1>{children}
    <Link className="back" to="/">Return home</Link></section></Frame>;
}

export function Entry() {
  const { id } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [token] = useState(newSecret);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invitation = hash.slice(1);
  if (id && sessionStorage.getItem(key(id))) return <Navigate replace to={path(id)} />;
  if (id && !/^[a-f0-9]{64}$/.test(invitation)) return <Notice title="Incomplete invitation"><p>Ask the owner for the full invitation link.</p></Notice>;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fields = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await requestRoom<{ id: string }>(id ? '/' + id + '/join' : '', token, id
        ? { name: fields.get('person'), invitation }
        : { name: fields.get('incident'), ownerName: fields.get('person') });
      sessionStorage.setItem(key(result.id), token);
      navigate(path(result.id), { replace: true });
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return <Frame><section className="sheet entry">
    <div className="terrain" aria-hidden="true">
      <svg viewBox="0 0 400 560" preserveAspectRatio="xMidYMid slice" fill="none">
        <g stroke="#89ceff" opacity=".32">
          {Array.from({length: 43}, (_, i) => <path key={i} transform={`translate(${i*13-260} 0)`}
            d="M-90 -10C180 60 20 145 195 218S192 350 295 406 455 470 480 585"/>)}
        </g>
        <path d="M0 385L95 398 200 280 248 119 400 80" stroke="#bce6ff" strokeWidth="2" strokeDasharray="6 7"/>
        <g fill="#fff" stroke="#62b4ff" strokeWidth="3"><circle cx="95" cy="398" r="6"/><circle cx="248" cy="119" r="6"/></g>
      </svg>
      <div className="crosshair"><span/></div>
      <div className="caption">18°33′41″ N &nbsp; 73°41′39″ E</div>
    </div>
    <form onSubmit={submit}>
      <div className="kicker">{id ? 'Guest access' : 'Incident owner'}</div>
      <h1>{id ? 'Join incident' : 'Start an incident'}</h1>
      <p>{id ? 'Enter your name so others can identify you in the room.' : 'Create a private room and invite your response team with a link.'}</p>
      {!id && <label>Incident name<input name="incident" required maxLength={120} pattern=".*\S.*" placeholder="e.g. Warehouse fire" /></label>}
      <label>Your name<input name="person" autoComplete="name" required maxLength={60} pattern=".*\S.*" placeholder="Full name" /></label>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Opening room…' : id ? 'Join incident' : 'Create incident'}<span aria-hidden="true">→</span></button>
      <small>{id ? 'No account or installation required.' : 'Joining an existing incident? Open your invitation link.'}</small>
    </form>
  </section></Frame>;
}

function Invitation({ url }: { url: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setResult('Invitation copied');
    } catch {
      field.current?.select();
      setResult('Copy the selected link to share it.');
    }
  }
  return <div className="invite">
    <label htmlFor="invitation">Invite your team</label>
    <div><input id="invitation" ref={field} readOnly value={url} onFocus={e => e.target.select()}/>
      <button className="primary" onClick={copy}>Copy link</button></div>
    <small role="status">{result || 'Anyone with this link can join until the incident ends.'}</small>
  </div>;
}

function elapsed(start: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

export function Review() {
  const { id = '' } = useParams();
  const token = useLocation().hash.slice(1);
  if (!/^[a-f0-9]{64}$/.test(token)) return <Notice title="Private review link required"/>;
  return <Frame><section className="sheet review"><Timeline id={id} token={token} review/>
    <Link className="back" to="/">Return home</Link>
  </section></Frame>;
}

export function Room() {
  const { id = '' } = useParams();
  const [token] = useState(() => sessionStorage.getItem(key(id)) ?? '');
  const [error, setError] = useState('');
  const [action, setAction] = useState<'leave' | 'end'>();
  const [busy, setBusy] = useState(false);
  const [ownerLeft, setOwnerLeft] = useState(() => sessionStorage.getItem(key(id) + ':left') === 'yes');
  const { room, chatAvailable, members, status, setStatus, offline, now, fleet, catalog, assign, presence, move, annotations, annotate, messages, sendChat } = useLiveRoom(id, token, ownerLeft);
  const [selectedId, setSelectedId] = useState('');
  const selected = fleet.drones.find(d => d.id === selectedId) ?? fleet.drones.find(d => d.available) ?? fleet.drones[0];
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [zoomTo, setZoomTo] = useState<Annotation>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const [snapshot, setSnapshot] = useState<SharedLocation>();
  const workspace = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const mapArea = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [focus, setFocus] = useState<MapPoint>();
  const owner = !!room?.invitation || ownerLeft;
  const dialog = useRef<HTMLDialogElement>(null);

  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    setError('');
    try {
      await requestRoom('/' + id + '/' + action, token, {});
      if (owner && action === 'leave') {
        sessionStorage.setItem(key(id) + ':left', 'yes');
        setOwnerLeft(true);
      } else {
        sessionStorage.removeItem(key(id));
        sessionStorage.removeItem(key(id) + ':left');
      }
      setStatus(action === 'end' ? 'ended' : 'left');
    } catch (e) {
      if (e instanceof AccessError && e.status === 410) setStatus('ended');
      else setError(message(e));
    } finally {
      setBusy(false);
      dialog.current?.close();
    }
  }

  function button(kind: 'leave' | 'end') {
    return <button className={kind} onClick={() => { setAction(kind); dialog.current?.showModal(); }}>
      {kind === 'end' ? 'End incident' : 'Leave room'}</button>;
  }
  const modal = <dialog ref={dialog} aria-labelledby="confirm-title">
    <h1 id="confirm-title">{action === 'end' ? 'End incident?' : 'Leave room?'}</h1>
    <p>{action === 'end' ? 'Everyone will lose live access immediately. This cannot be undone.'
      : owner ? 'The room will stay open. Keep this tab to end the incident later.' : 'You will need the invitation link to join again.'}</p>
    <footer><button disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
      <button className="end" disabled={busy} onClick={confirm}>{busy ? 'Working…' : action === 'end' ? 'End for everyone' : 'Leave now'}</button>
    </footer></dialog>;

  const reviewKey = sessionStorage.getItem('review:' + id);
  if (status === 'ended' || (!token && reviewKey)) return <Notice title="Incident ended"><p>Live access has stopped for everyone.</p>
    {reviewKey && <><Link to={'/review/' + id + '#' + reviewKey}>Open read-only review</Link>
      <p>Bookmark the review page to return later. Anyone with its link can see your history, including your private messages and files.</p></>}
  </Notice>;
  if (status === 'denied' || !token) return <Notice title="Access required"><p>Open your invitation link to join this room.</p></Notice>;
  if (status === 'left' || ownerLeft) return <Notice title="You left the room">
    {owner && <><p>You can still end the incident from this tab.</p>{button('end')}{modal}</>}
    {error && <p role="alert">{error}</p>}
  </Notice>;
  if (!room) return <Notice title={offline ? 'Reconnecting…' : 'Opening room…'} />;
  const alerts = messages.filter(m => m.emergency && m.recipients.includes(room.selfId)
    && !m.acknowledgements.some(a => a.actorId === room.selfId));
  const urgent = alerts.at(-1);
  const unread = messages.filter(m => m.sequence > seen && m.senderId !== room.selfId).length;
  function toggleChat(open: boolean) {
    if (!open) setSeen(messages.at(-1)?.sequence ?? 0);
    setChatOpen(open);
    if (open) panel.current?.scrollIntoView?.({ block: 'nearest' });
    if (panel.current) panel.current.scrollTop = 0;
  }
  function jump(target: 'team' | 'chat' | 'map' | 'fleet' | 'history') {
    if (target === 'team' || target === 'chat') toggleChat(target === 'chat');
    if (target === 'history') setHistoryOpen(true);
    requestAnimationFrame(() => {
      const root = workspace.current;
      const section = target === 'map' ? mapArea.current : target === 'fleet' ? root?.querySelector('.fleet')
        : target === 'history' ? root?.parentElement?.querySelector('.timeline') : panel.current;
      section?.scrollIntoView?.({ block: 'start' });
    });
  }
  function showLocation(location: SharedLocation) {
    setSnapshot(location);
    if (location.annotation) locateMark(location.annotation);
    else {
      setFocus({ ...location });
      mapArea.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }
  const current = members.filter(p => p.leftAt === null);
  const locationState = (p: typeof members[number]) =>
    freshness(presence[p.id] ?? p.location?.recordedAt, now, !offline && p.online, !!p.location);
  const markers: ResponseMarker[] = current.flatMap(p => {
    if (!p.location) return [];
    const state = locationState(p);
    const old = state !== 'Live';
    return [{ ...p.location, id: p.id, label: p.name.slice(0, 22) + (old ? ' · Last known' : ' · Live'),
      color: old ? '#79889b' : p.id === room.selfId ? '#245df4' : '#009877' }];
  });
  for (const d of fleet.drones) {
    if (!d.position) continue;
    const state = freshness(d.position.timestamp, now, d.connected && !offline, d.available);
    markers.push({ id: d.id, ...d.position, label: d.name + ' · ' + state,
      color: state !== 'Live' ? '#79889b' : selected?.id === d.id ? '#ff622e' : '#f2a51a' });
  }
  if (snapshot && !snapshot.annotation) markers.push({
    ...snapshot, id: 'message-location', label: 'Message · ' + snapshot.label, color: '#fa5db1',
  });
  function changeDraft(next?: Draft) {
    setError('');
    setDraft(next);
  }
  function locateMark(item: Annotation) {
    setZoomTo({ ...item });
    mapArea.current?.scrollIntoView({ block: 'nearest' });
  }
  async function save(change: AnnotationChange) {
    if (saving) return;
    setSaving(true);
    const result = await annotate(change);
    setSaving(false);
    if (!result.ok) setError(result.error);
    else changeDraft();
  }
  async function place(point: MapPoint) {
    if (draft) {
      if (!saving) changeDraft(addVertex(draft, point));
      return;
    }
    setMoving(false);
    setError('');
    if (!await move(point)) setError('Position update unconfirmed. Check your connection and try again.');
  }
  const coords = (point: MapPoint) => point.latitude.toFixed(5) + ', ' + point.longitude.toFixed(5);

  return <Frame><section className="sheet room live-room">
    <div className="room-heading">
      <div><div className="kicker" role="status">{offline ? 'Reconnecting · Last known details' : 'Active incident'} · {elapsed(room.incident.startedAt)}</div>
        <h1>{room.incident.name}</h1></div>
      <footer><button aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
        {historyOpen ? 'Hide timeline' : 'Timeline'}</button>
      <button className="primary" aria-expanded={chatOpen} onClick={() => toggleChat(!chatOpen)}>
        {chatOpen ? 'Team & map' : 'Chat' + (unread ? ' (' + unread + ')' : '')}
      </button>{button('leave')}{owner && button('end')}</footer>
    </div>
    {offline && <div className="connection-note" role="status">
      {chatAvailable ? 'Chat available · Checking for messages every 3 seconds. Map and telemetry show last known data.'
        : 'Reconnecting · Your draft stays in this tab. Messages and map updates are paused.'}
    </div>}
    {urgent && <section className="emergency-banner" role="alert">
      <div><strong>Emergency · {members.find(m => m.id === urgent.senderId)?.name} · {new Date(urgent.sentAt).toLocaleTimeString()}</strong>
        <div>{urgent.text}</div>{alerts.length > 1 && <span>{alerts.length - 1} more pending</span>}</div>
      <Receipt key={urgent.sequence} message={urgent} selfId={room.selfId} offline={!chatAvailable} send={sendChat}/>
    </section>}
    {historyOpen && <Timeline id={id} token={token}/>}
    <nav className="room-nav" aria-label="Room shortcuts">
      <button onClick={() => jump('map')}>Map</button>
      <button onClick={() => jump('fleet')}>Drones</button>
      <button onClick={() => jump('team')}>Team</button>
      <button onClick={() => jump('chat')}>Chat{!chatOpen && unread > 0 && <b>{unread > 99 ? '99+' : unread}</b>}</button>
      <button onClick={() => jump('history')}>History</button>
    </nav>
    <div className="workspace" ref={workspace}>
      <FleetPanel fleet={fleet} catalog={catalog} owner={owner} selected={selected} offline={offline}
        now={now} assign={assign} select={d => {
          setSelectedId(d.id);
          if (d.position) setFocus({ ...d.position });
        }}/>
      <div className="map-area" ref={mapArea}>
        {!draft && <div className="map-bar"><strong>{moving && !offline ? 'Select your position on the map' : 'Simulated positions'}</strong>
          <button className="primary" disabled={offline} aria-pressed={moving} onClick={() => setMoving(!moving)}>
            {moving ? 'Cancel move' : 'Move my pin'}
          </button></div>}
        {!moving && <DrawingTools draft={draft} setDraft={changeDraft} disabled={offline} busy={saving} save={save}/>}
        {error && <p role="alert">{error}</p>}
        {snapshot && <div className="map-bar snapshot">
          <span>Message snapshot · {snapshot.label} · {new Date(snapshot.recordedAt).toLocaleString()}</span>
          <button onClick={() => setSnapshot(undefined)}>Clear snapshot</button>
        </div>}
        <Suspense fallback={<div className="no-map">Loading map…</div>}>
          <ResponseMap markers={markers} focus={focus} annotations={annotations} draft={draft} zoomTo={zoomTo} snapshot={snapshot?.annotation}
            moving={(moving || !!draft) && !offline && !saving} onMove={place}/>
        </Suspense>
      </div>
      <aside ref={panel}>
        <div className="chat-tabs">
          <button aria-pressed={!chatOpen} onClick={() => toggleChat(false)}>Team &amp; map</button>
          <button aria-pressed={chatOpen} onClick={() => toggleChat(true)}>Messages{!chatOpen && unread ? ' · ' + unread : ''}</button>
        </div>
        <Chat drones={fleet.drones} id={id} token={token} selfId={room.selfId} members={members} annotations={annotations} messages={messages}
          open={chatOpen} reconnecting={offline} offline={!chatAvailable} send={sendChat} locate={showLocation}/>
        <div hidden={chatOpen}>
        {room.invitation && <Invitation url={location.origin + '/join/' + id + '#' + room.invitation}/>}
        <AnnotationList items={annotations} members={members} selfId={room.selfId} owner={owner}
          disabled={offline || moving || !!draft || saving} locate={locateMark} edit={changeDraft}
          remove={item => save({ id: item.id, version: item.version, shape: null })}/>
        <h2>Participants · {current.length} in room</h2>
        <ul>{members.map(p => {
          const left = p.leftAt !== null;
          const live = !offline && p.online && !left;
          const location = p.location;
          return <li key={p.id}>
            <span className="avatar">{p.name.slice(0,1).toUpperCase()}</span>
            <div className="person"><strong>{p.name}{p.id === room.selfId && ' (you)'}</strong>
              <div className={live ? 'online' : ''}>
                {left ? 'Left' : offline ? 'Connection unknown' : live ? 'Online' : 'Disconnected'}
                {p.id === room.incident.ownerId && ' · Owner'}
              </div>
              {!left && location && <button className="locate" onClick={() => { setFocus({ ...location }); jump('map'); }}
                aria-label={'Locate ' + p.name + ' on map'}>
                <b data-fresh={locationState(p)}>{locationState(p)}</b> {coords(location)} ↗
              </button>}
            </div>
          </li>;
        })}</ul>
        </div>
      </aside>
    </div>{modal}
  </section></Frame>;
}
