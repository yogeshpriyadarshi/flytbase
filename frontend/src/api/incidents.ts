import { config } from '../config';

export class AccessError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function newSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
}

export async function requestRoom<T>(path: string, token: string, body?: object): Promise<T> {
  const response = await fetch(config.apiUrl + '/api/incidents' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(body && 'file' in body && body.file ? 60000 : 8000),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json();
  if (!response.ok) throw new AccessError(response.status, result.error ?? 'Request failed.');
  return result;
}
