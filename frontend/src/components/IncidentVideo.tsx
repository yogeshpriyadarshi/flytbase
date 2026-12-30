import { useEffect, useRef, useState } from 'react';
import type { Freshness } from '@cockpit/protocol';
import { playWhep, type WhepState } from './whep';
import { freshness } from './freshness';

export function IncidentVideo({ url, name, offline }: { url: string | null; name: string; offline: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<Freshness>('Unavailable');
  const [detail, setDetail] = useState('Connecting');

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const video = ref.current;
    if (!url || offline || !video) return;
    let transport: WhepState = 'connecting';
    let last: number | undefined;
    let frameId: number | undefined;
    let previous = 0;
    let slow = false;
    let count = 0;
    let start = Date.now();
    const stop = playWhep(url, video, next => {
      transport = next;
      if (next === 'reconnecting') {
        setState('Disconnected');
        setDetail('Reconnecting');
      }
      if (next !== 'playing') {
        last = undefined;
        count = 0;
        slow = false;
        start = Date.now();
      }
    });
    const presented = () => {
      if (transport !== 'playing') return;
      last = Date.now();
      count++;
      if (last - start >= 1500) {
        slow = count * 1000 / (last - start) < 5;
        count = 0;
        start = last;
      }
    };
    const frame = () => {
      presented();
      frameId = video.requestVideoFrameCallback(frame);
    };
    if (typeof video.requestVideoFrameCallback === 'function') frameId = video.requestVideoFrameCallback(frame);
    const timer = setInterval(() => {
      if (transport === 'playing' && Date.now() - (last ?? start) > 8000) {
        setAttempt(value => value + 1);
        return;
      }
      if (frameId === undefined) {
        const decoded = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
        if (decoded > previous) {
          count += decoded - previous - 1;
          presented();
        }
        previous = decoded;
      }
      const health = freshness(last, Date.now(), transport !== 'reconnecting');
      setState(health === 'Live' && slow ? 'Delayed' : health);
      setDetail(transport === 'reconnecting' ? 'Reconnecting' : !last ? 'Waiting for frames'
        : health === 'Stale' ? 'Frames stopped' : slow ? 'Low frame rate' : health === 'Delayed' ? 'Waiting for new frames' : '');
    }, 250);
    return () => {
      clearInterval(timer);
      if (frameId !== undefined) video.cancelVideoFrameCallback(frameId);
      stop();
    };
  }, [url, offline, attempt]);

  const status = !url ? 'Unavailable' : offline ? 'Disconnected' : state;
  return <div className="incident-video">
    {url && !offline && <video ref={ref} autoPlay playsInline muted aria-label={name + ' camera'}/>}
    <div className="feed-status"><span>Camera · {name}</span><b data-fresh={status}>{status}</b></div>
    {status !== 'Live' && <div className="feed-note">{!url ? 'Camera off' : offline ? 'Connection lost' : detail || status}</div>}
  </div>;
}
