import { expect, it, vi } from 'vitest';
import { playWhep } from './whep';

it('retries a negotiated camera that never delivers a track and cancels on unmount', async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  class Peer {
    iceGatheringState = 'complete';
    close = close;
    addTransceiver() {}
    async createOffer() { return { sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
  }
  const fetch = vi.fn(async () => new Response('answer'));
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('fetch', fetch);
  try {
    const state = vi.fn();
    const stop = playWhep('/camera', document.createElement('video'), state);
    await vi.advanceTimersByTimeAsync(10000);
    expect(state).toHaveBeenLastCalledWith('reconnecting');
    expect(close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(20000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
