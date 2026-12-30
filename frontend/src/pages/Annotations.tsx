import { useState } from 'react';
import {
  annotationKinds, minimumVertices, vertexLimit,
  type Annotation, type AnnotationChange, type AnnotationResult, type MapPoint,
  type Participant, type Shape,
} from '@cockpit/protocol';
import { newSecret } from '../api/incidents';

export interface Draft extends Shape {
  id: string;
  version: number;
}

const names = { pin: 'Pin', line: 'Line', area: 'Area', restricted: 'Restricted zone' };

export function addVertex(draft: Draft, point: MapPoint): Draft {
  if (draft.points.length >= vertexLimit) return draft;
  return { ...draft, points: draft.kind === 'pin' ? [point] : [...draft.points, point] };
}

interface ToolsProps {
  draft?: Draft;
  setDraft: (draft?: Draft) => void;
  disabled: boolean;
  busy: boolean;
  save: (change: AnnotationChange) => void;
}

export function DrawingTools({ draft, setDraft, disabled, busy, save }: ToolsProps) {
  if (!draft) return <div className="drawing-tools" role="group" aria-label="Add map annotation">
    {annotationKinds.map(kind => <button key={kind} disabled={disabled}
      onClick={() => setDraft({ id: newSecret(), version: 0, kind, points: [], label: '' })}>
      <i aria-hidden="true" className={'swatch ' + kind}/>{names[kind]}
    </button>)}
  </div>;

  const count = draft.points.length;
  const min = minimumVertices[draft.kind];
  const instructions = draft.kind === 'pin' ? 'Tap the map to place or move the pin.'
    : count === vertexLimit ? 'Point limit reached.' : min === 3 ? 'Tap corners in order. The outline closes automatically.'
    : 'Tap each point along the line.';
  return <form className="drawing-editor" onSubmit={e => {
    e.preventDefault();
    if (!busy && !disabled && count >= min && draft.label.trim()) {
      const { id, version, ...shape } = draft;
      save({ id, version, shape });
    }
  }}>
    <div><strong>{draft.version ? 'Edit' : 'New'} {names[draft.kind].toLowerCase()}</strong>
      <span>{instructions} {count} {count === 1 ? 'point' : 'points'}{count < min && ' · minimum ' + min}</span></div>
    <div>
      <input aria-label="Map label" placeholder="Map label" maxLength={80} required value={draft.label}
        disabled={busy} onChange={e => setDraft({ ...draft, label: e.target.value })}/>
      <button type="button" disabled={!count || busy} onClick={() => setDraft({ ...draft, points: draft.points.slice(0, -1) })}>Undo</button>
      {draft.kind !== 'pin' && <button type="button" disabled={!count || busy}
        onClick={() => setDraft({ ...draft, points: [] })}>Redraw</button>}
      <button type="button" disabled={busy} onClick={() => setDraft()}>Cancel</button>
      <button className="primary" disabled={disabled || busy || count < min || !draft.label.trim()}>
        {busy ? 'Saving…' : draft.version ? 'Save changes' : 'Share on map'}
      </button>
    </div>
  </form>;
}

interface ListProps {
  items: Annotation[];
  members: Participant[];
  selfId: string;
  owner: boolean;
  disabled: boolean;
  locate: (item: Annotation) => void;
  edit: (item: Draft) => void;
  remove: (item: Annotation) => void;
}

export function AnnotationList({ items, members, selfId, owner, disabled, locate, edit, remove }: ListProps) {
  const [pending, setPending] = useState<Annotation>();
  const name = (id: string) => members.find(m => m.id === id)?.name ?? 'Participant';
  return <section className="mark-list">
    <h2>Shared map · {items.length}</h2>
    {!items.length && <small>Use a map tool to mark a location or boundary for everyone.</small>}
    <ul>{items.map(item => {
      const { id, version, kind, label, points } = item;
      const confirm = pending?.id === id && pending.version === version;
      return <li key={id}>
        <button className="mark-name" onClick={() => locate(item)} title="Center on map">
          <i className={'swatch ' + kind} aria-hidden="true"/>{label} ↗
        </button>
        <div>{names[kind]} · {name(item.creatorId)}</div>
        {version > 1 && <div>Updated by {name(item.updatedBy)} · Revision {version}</div>}
        {(owner || item.creatorId === selfId) && <div className="mark-actions">
          {confirm ? <>
            <button disabled={disabled} onClick={() => setPending(undefined)}>Cancel</button>
            <button className="remove" disabled={disabled} onClick={() => {
              setPending(undefined);
              remove(item);
            }}>Remove for everyone</button>
          </> : <>
            <button disabled={disabled} onClick={() => {
              setPending(undefined);
              locate(item);
              edit({ id, version, kind, label, points });
            }}>Edit</button>
            <button disabled={disabled} onClick={() => setPending(item)}>Remove</button>
          </>}
        </div>}
      </li>;
    })}</ul>
  </section>;
}
