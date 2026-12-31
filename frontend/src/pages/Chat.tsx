import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  attachmentLimit, attachmentTypes, type Annotation, type ChatContext, type ChatDraft,
  type IncidentDrone, type ChatFile, type ChatMessage, type LocatedParticipant, type SharedLocation,
} from '@cockpit/protocol';
import { AccessError, newSecret } from '../api/incidents';
import { config } from '../config';
import './chat.css';

interface ChatProps {
  drones: IncidentDrone[];
  id: string;
  token: string;
  selfId: string;
  members: LocatedParticipant[];
  annotations: Annotation[];
  messages: ChatMessage[];
  offline: boolean;
  reconnecting: boolean;
  open: boolean;
  send: (input: ChatDraft | number) => Promise<void>;
  locate: (point: SharedLocation) => void;
}

function time(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function Attachment({ id, token, message, review = false }: Pick<ChatProps, 'id' | 'token'> & { message: Pick<ChatMessage, 'file' | 'sequence'>; review?: boolean }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const file = message.file!;
  const image = file.type.startsWith('image/');
  const link = useRef<HTMLAnchorElement>(null);
  const controller = useRef<AbortController>();
  useEffect(() => () => {
    controller.current?.abort();
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  async function load() {
    setBusy(true);
    setError(false);
    controller.current = new AbortController();
    try {
      const response = await fetch(config.apiUrl + '/api/incidents/' + id + (review ? '/review' : '') + '/messages/' + message.sequence + '/file', {
        headers: { Authorization: 'Bearer ' + token }, signal: controller.current.signal,
      });
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (controller.current.signal.aborted) return;
      const src = URL.createObjectURL(image ? blob.slice(0, blob.size, file.type) : blob);
      setUrl(src);
      if (!image && link.current) {
        link.current.href = src;
        link.current.click();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <div className="chat-file">
    {!url && <button onClick={load} disabled={busy}>{busy ? 'Loading…' : image ? 'View photo' : 'Download'} · {file.name} ({Math.ceil(file.size / 1024)} KB)</button>}
    {url && image && <img src={url} alt={file.name}/>}
    <a ref={link} hidden={!url} download={file.name} href={url || undefined}>Download {file.name}</a>
    {error && <span role="alert">File unavailable. Try again.</span>}
  </div>;
}

export function Receipt({ message, selfId, offline, send }: Pick<ChatProps, 'selfId' | 'offline' | 'send'> & { message: ChatMessage }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!message.recipients.includes(selfId)) return null;
  if (message.acknowledgements.some(a => a.actorId === selfId)) return <span>✓ Acknowledged</span>;
  return <><button disabled={offline || pending} onClick={async () => {
    setPending(true);
    setFailed(false);
    try { await send(message.sequence); }
    catch { setFailed(true); }
    finally { setPending(false); }
  }}>{pending ? 'Confirming…' : 'Acknowledge'}</button>
    {failed && <span role="alert">Unconfirmed. Retry.</span>}</>;
}

function encode(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function Chat({ id, drones, token, members, selfId, annotations, messages, offline, reconnecting, send, locate, open }: ChatProps) {
  const [text, setText] = useState('');
  const [audience, setAudience] = useState<'everyone' | 'selected' | 'emergency'>('everyone');
  const [selected, setSelected] = useState<string[]>([]);
  const [context, setContext] = useState('');
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState('');
  useEffect(() => {
    if (!file?.type.startsWith('image/')) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requestId, setRequestId] = useState(newSecret);
  const history = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const candidates = members.filter(p => p.leftAt === null && p.id !== selfId);
  const name = (actorId: string) => actorId === selfId ? 'You' : members.find(p => p.id === actorId)?.name ?? 'Participant';
  const last = messages.at(-1);
  const emergency = audience === 'emergency';
  const targeted = audience === 'selected';
  const missing = selected.filter(person => !candidates.some(p => p.id === person));
  const mark = annotations.find(a => a.id + '/' + a.version === context);
  const drone = drones.find(d => 'drone:' + d.id === context);
  const invalidContext = !!context && context !== 'location' && !mark && !drone;

  useEffect(() => {
    const el = history.current;
    if (open && el) el.scrollTop = el.scrollHeight;
  }, [last?.sequence, open]);

  function changed() {
    setRequestId(newSecret());
    setError('');
  }

  function attach(value?: File) {
    changed();
    setFile(undefined);
    if (!value) return;
    if (!value.size || value.size > attachmentLimit || !attachmentTypes.some(t => t === value.type)) {
      setError('Choose a JPEG, PNG, WebP, PDF or text file up to 5 MB.');
      return;
    }
    setFile(value);
  }

  const blocked = offline || busy || invalidContext || (targeted && (!selected.length || missing.length > 0))
    || (!text.trim() && (emergency || (!context && !file)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked) return;
    setBusy(true);
    setError('');
    const ref: ChatContext | undefined = mark ? { kind: 'annotation', id: mark.id, version: mark.version }
      : drone ? { kind: 'drone', deviceId: drone.id }
      : context === 'location' ? { kind: context } : undefined;
    try {
      await send({
        requestId, text, recipients: targeted ? selected : 'everyone', emergency, context: ref,
        file: file && { name: file.name, type: file.type as ChatFile['type'], base64: await encode(file) },
      });
      setText('');
      setContext('');
      setFile(undefined);
      if (emergency) setAudience('everyone');
      changed();
    } catch (e) {
      setError(e instanceof AccessError ? e.message : 'Send unconfirmed. Retry this draft to avoid duplicates.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="chat" hidden={!open} aria-label="Incident chat">
    <div className="chat-log" role="log" aria-label="Messages" ref={history}>
      {!messages.length && <p>Share an update, a photo or a point on the map.</p>}
      {messages.map(m => {
        const mine = m.senderId === selfId;
        return <article key={m.sequence} className={m.emergency ? 'urgent' : mine ? 'mine' : ''}>
          <div className="chat-meta"><strong>{name(m.senderId)}</strong><time>{time(m.sentAt)}</time></div>
          <div className="chat-to">{m.emergency ? 'Emergency · Everyone' : m.public ? 'Everyone' : 'Private · ' + m.recipients.map(name).join(', ')}</div>
          {m.text && <p>{m.text}</p>}
          {m.location && <button className="context-link" onClick={() => locate(m.location!)}>
            {m.location.label} ↗ · {time(m.location.recordedAt)}
          </button>}
          {m.file && <Attachment id={id} token={token} message={m}/>}
          {mine && m.recipients.length > 0 && <details>
            <summary>Acknowledged {m.acknowledgements.length}/{m.recipients.length}</summary>
            {m.recipients.map(person => {
              const ack = m.acknowledgements.find(a => a.actorId === person);
              return <div key={person}>{name(person)} · {ack ? time(ack.recordedAt) : 'Pending'}</div>;
            })}
          </details>}
          <Receipt message={m} selfId={selfId} offline={offline} send={send}/>
        </article>;
      })}
    </div>
    {reconnecting && <div className="connection-note" role="status">
      {offline ? 'Reconnecting. Your draft is unsent.' : 'Chat updates every 3 seconds. Live positions are paused.'}
    </div>}
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <select aria-label="Send to" value={audience} onChange={e => {
          changed();
          setAudience(e.target.value as typeof audience);
        }}>
          <option value="everyone">Everyone</option>
          <option value="selected">Selected people · Private</option>
          <option value="emergency">Emergency · Everyone</option>
        </select>
        {targeted && <div className="recipients">
          {!candidates.length && 'No other participants yet.'}
          {candidates.map(p => <label key={p.id}>
            <input type="checkbox" checked={selected.includes(p.id)} onChange={e => {
              changed();
              setSelected(e.target.checked ? [...selected, p.id] : selected.filter(value => value !== p.id));
            }}/>{p.name}{reconnecting ? ' (status unknown)' : !p.online && ' (offline)'}
          </label>)}
          {!!missing.length && <button type="button" onClick={() => {
            changed(); setSelected(selected.filter(person => !missing.includes(person)));
          }}>Remove departed recipients</button>}
        </div>}
        <textarea aria-label="Message" rows={2} maxLength={2000} placeholder={emergency ? 'Urgent instruction for everyone' : 'Write an update…'}
          value={text} onChange={e => { changed(); setText(e.target.value); }}/>
        <select aria-label="Link location" value={context} onChange={e => { changed(); setContext(e.target.value); }}>
          <option value="">No location linked</option>
          <option value="location">My simulated position</option>
          {drones.map(d => <option key={d.id} disabled={!d.connected || !d.position} value={'drone:' + d.id}>{d.name} position</option>)}
          {invalidContext && <option value={context}>Mark changed · choose again</option>}
          {annotations.map(a => <option key={a.id} value={a.id + '/' + a.version}>{a.label} · v{a.version}</option>)}
        </select>
        <input hidden ref={fileInput} type="file" accept={attachmentTypes.join(',')} onChange={e => {
          attach(e.target.files?.[0]); e.target.value = '';
        }}/>
        <input hidden ref={camera} type="file" capture="environment" accept="image/jpeg,image/png,image/webp" onChange={e => {
          attach(e.target.files?.[0]); e.target.value = '';
        }}/>
        {file && preview && <img src={preview} alt="Photo ready to send"/>}
        {file && <button type="button" onClick={() => attach()}>Remove {file.name} ×</button>}
        <div className="chat-actions">
          <button type="button" onClick={() => camera.current?.click()}>Photo</button>
          <button type="button" onClick={() => fileInput.current?.click()}>File</button>
          <button className={emergency ? 'end' : 'primary'} disabled={blocked}>
            {busy ? 'Sending…' : emergency ? 'Broadcast' : targeted ? 'Send privately' : 'Send'}
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </form>
  </section>;
}
