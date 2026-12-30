import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { IncidentRoom } from '@cockpit/protocol';
import { AccessError, newSecret, requestRoom } from '../api/incidents';
import './incidents.css';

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

export function Room() {
  const { id = '' } = useParams();
  const [token] = useState(() => sessionStorage.getItem(key(id)) ?? '');
  const [room, setRoom] = useState<IncidentRoom>();
  const [status, setStatus] = useState<'open' | 'left' | 'ended' | 'denied'>('open');
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState<'leave' | 'end'>();
  const [busy, setBusy] = useState(false);
  const [ownerLeft, setOwnerLeft] = useState(() => sessionStorage.getItem(key(id) + ':left') === 'yes');
  const owner = !!room?.invitation || ownerLeft;
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (status !== 'open' || ownerLeft || !token) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await requestRoom<IncidentRoom>('/' + id, token);
        if (cancelled) return;
        setRoom(data);
        setOffline(false);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof AccessError && [410, 403].includes(e.status)) {
          sessionStorage.removeItem(key(id));
          setStatus(e.status === 410 ? 'ended' : 'denied');
          return;
        }
        setOffline(true);
      }
      timer = setTimeout(refresh, 1000);
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [id, token, status, ownerLeft]);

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
      setRoom(undefined);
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

  if (status === 'ended') return <Notice title="Incident ended"><p>Live access has stopped for everyone.</p></Notice>;
  if (status === 'denied' || !token) return <Notice title="Access required"><p>Open your invitation link to join this room.</p></Notice>;
  if (status === 'left' || ownerLeft) return <Notice title="You left the room">
    {owner && <><p>You can still end the incident from this tab.</p>{button('end')}{modal}</>}
    {error && <p role="alert">{error}</p>}
  </Notice>;
  if (!room) return <Notice title={offline ? 'Reconnecting…' : 'Opening room…'} />;
  const current = room.participants.filter(p => p.leftAt === null);
  return <Frame><section className="sheet room">
    <div className="kicker">{offline ? 'Reconnecting · Last known details' : 'Active incident'} · {elapsed(room.incident.startedAt)}</div>
    <h1>{room.incident.name}</h1>
    {room.invitation && <Invitation url={location.origin + '/join/' + id + '#' + room.invitation}/>}
    <h2>Participants · {current.length} in room</h2>
    <ul>{room.participants.map(p => <li key={p.id}>
      <span className="avatar">{p.name.slice(0,1).toUpperCase()}</span>
      <strong>{p.name}{p.id === room.selfId && ' (you)'}</strong>
      {p.id === room.incident.ownerId && <span>Owner</span>}
      {p.leftAt !== null && <span>Left</span>}
    </li>)}</ul>
    {error && <p role="alert">{error}</p>}
    <footer>{button('leave')}{owner && button('end')}</footer>{modal}
  </section></Frame>;
}
