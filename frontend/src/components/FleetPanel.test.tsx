import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { IncidentDrone } from '@cockpit/protocol';
import { batteryWarning, freshness } from './freshness';
import { FleetPanel } from './FleetPanel';
import { IncidentVideo } from './IncidentVideo';

const media = vi.hoisted(() => ({ start: vi.fn(), close: vi.fn() }));
vi.mock('./whep', () => ({
  playWhep(url: string, _el: HTMLVideoElement, update: (state: string) => void) {
    media.start(url);
    update('playing');
    return media.close;
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('classifies the five freshness states at the configured boundaries', () => {
  expect(freshness(100, 2100, true)).toBe('Live');
  expect(freshness(100, 2101, true)).toBe('Delayed');
  expect(freshness(100, 5100, true)).toBe('Delayed');
  expect(freshness(100, 5101, true)).toBe('Stale');
  expect(freshness(100, 101, false)).toBe('Disconnected');
  expect(freshness(100, 101, false, false)).toBe('Unavailable');
  expect(freshness(undefined, 101, true)).toBe('Unavailable');
});

it('matches the simulator warning thresholds', () => {
  expect(batteryWarning(20.1)).toBe('');
  expect(batteryWarning(20)).toBe('Low battery');
  expect(batteryWarning(5)).toBe('Critical battery');
});

const scout: IncidentDrone = {
  id: 'drone-1', name: 'Scout', connected: true, available: true, videoUrl: '/first',
  position: { latitude: 18, longitude: 73, timestamp: 9999, height: 31 },
  samples: {
    global_position: { at: 9999, value: { height: 31 } },
    battery: { at: 1000, value: { percent: 14 } },
    new_sensor: { at: 7000, value: { custom_field: 'Clear' } },
  },
};

it('shows stale battery separately from a live position and renders unfamiliar topics', () => {
  const second = { ...scout, id: 'drone-2', name: 'Second', videoUrl: '/second', samples: {} };
  const props = { fleet: { drones: [scout, second], simulatorConnected: true }, catalog: [], select: vi.fn(),
    owner: false, offline: false, now: 10000, assign: vi.fn() };
  const { rerender } = render(<FleetPanel {...props} selected={scout}/>);
  expect(screen.getByRole('alert')).toHaveTextContent('Low battery · 14% (Stale)');
  expect(screen.getByText('Position').parentElement).toHaveTextContent('Live');
  fireEvent.click(screen.getByText('new sensor'));
  expect(screen.getByText('custom field')).toBeInTheDocument();
  expect(screen.getByText('Clear')).toBeInTheDocument();
  expect(screen.getByText('new sensor')).toHaveTextContent('Delayed');
  fireEvent.click(screen.getByText('Second'));
  expect(props.select).toHaveBeenCalledWith(second);
  rerender(<FleetPanel {...props} selected={second}/>);
  expect(media.close).toHaveBeenCalledTimes(1);
  expect(media.start).toHaveBeenLastCalledWith('/second');
  expect(screen.queryByText('custom field')).toBeNull();
});

it('waits for actual frames and ages a stalled video even when WebRTC says playing', () => {
  vi.useFakeTimers();
  const { container, rerender } = render(<IncidentVideo url="/first" name="Scout" offline={false}/>);
  const video = container.querySelector('video')!;
  let frames = 0;
  Object.defineProperty(video, 'getVideoPlaybackQuality', { value: () => ({ totalVideoFrames: frames }) });
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  tick(250);
  expect(screen.getByText('Unavailable')).toBeVisible();
  frames = 10;
  tick(250);
  expect(screen.getByText('Live')).toBeVisible();
  tick(2250);
  expect.soft(container.querySelector('[data-fresh]')?.textContent, 'Frame count unchanged for 2.25 s').toBe('Delayed');
  tick(3000);
  expect(container.querySelector('[data-fresh]')?.textContent, 'Frame count unchanged for 5.25 s').toBe('Stale');
  rerender(<IncidentVideo url="/first" name="Scout" offline/>);
  expect(screen.getByText('Disconnected')).toBeVisible();
  expect(container.querySelector('video')).toBeNull();
});

it('detects low frame rate using browser presentation callbacks and recovers on normal cadence', () => {
  vi.useFakeTimers();
  let frame: () => void;
  const proto = HTMLVideoElement.prototype;
  const callback = Object.getOwnPropertyDescriptor(proto, 'requestVideoFrameCallback');
  const cancel = Object.getOwnPropertyDescriptor(proto, 'cancelVideoFrameCallback');
  const cancelled = vi.fn();
  Object.defineProperty(proto, 'requestVideoFrameCallback', { configurable: true, value: (cb: () => void) => {
    frame = cb;
    return 1;
  } });
  Object.defineProperty(proto, 'cancelVideoFrameCallback', { configurable: true, value: cancelled });
  try {
    const { unmount } = render(<IncidentVideo url="/test" name="Scout" offline={false}/>);
    function advance(frames: number, interval: number) {
      act(() => {
        for (let i = 0; i < frames; i++) {
          vi.advanceTimersByTime(interval);
          frame();
        }
        vi.advanceTimersByTime(250);
      });
    }
    advance(5, 350);
    expect(screen.getByText('Delayed')).toBeVisible();
    advance(40, 50);
    expect(screen.getByText('Live')).toBeVisible();
    unmount();
    expect(cancelled).toHaveBeenCalled();
  } finally {
    if (callback) Object.defineProperty(proto, 'requestVideoFrameCallback', callback);
    else Reflect.deleteProperty(proto, 'requestVideoFrameCallback');
    if (cancel) Object.defineProperty(proto, 'cancelVideoFrameCallback', cancel);
    else Reflect.deleteProperty(proto, 'cancelVideoFrameCallback');
  }
});

it('pauses video on limited connections, preserves alerts and respects manual overrides', () => {
  const network = Object.assign(new EventTarget(), { effectiveType: '4g', saveData: false });
  const original = Object.getOwnPropertyDescriptor(navigator, 'connection');
  Object.defineProperty(navigator, 'connection', { value: network, configurable: true });
  try {
    render(<FleetPanel fleet={{ drones: [scout], simulatorConnected: true }} selected={scout} catalog={[]}
      owner={false} offline={false} select={vi.fn()} assign={vi.fn()} now={10000}/>);
    expect(media.start).toHaveBeenCalledTimes(1);
    network.saveData = true;
    act(() => { network.dispatchEvent(new Event('change')); });
    expect(media.close).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Video paused/)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Low battery');
    fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'on' } });
    expect(media.start).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'off' } });
    network.saveData = false;
    act(() => { network.dispatchEvent(new Event('change')); });
    expect(media.start).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'auto' } });
    expect(media.start).toHaveBeenCalledTimes(3);
  } finally {
    if (original) Object.defineProperty(navigator, 'connection', original);
    else Reflect.deleteProperty(navigator, 'connection');
    sessionStorage.removeItem('incident-video-mode');
  }
});
