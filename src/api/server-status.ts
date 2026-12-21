import { Dispatcher } from 'rewild-common';

const API_BASE_URL = process.env.API_BASE_URL ?? '';

export const SLOW_REQUEST_MS = 3000;

export type ServerStatusEvents = { kind: 'changed' };

/** Reports when a server request is slow, which means the server is starting from zero. */
export class ServerStatus {
  readonly dispatcher = new Dispatcher<ServerStatusEvents>();
  private slowCount = 0;

  get starting(): boolean {
    return this.slowCount > 0;
  }

  track<T>(request: Promise<T>): Promise<T> {
    let slow = false;
    const timer = setTimeout(() => {
      slow = true;
      this.slowCount++;
      if (this.slowCount === 1) this.dispatcher.dispatch({ kind: 'changed' });
    }, SLOW_REQUEST_MS);

    const settle = () => {
      clearTimeout(timer);
      if (!slow) return;
      this.slowCount--;
      if (this.slowCount === 0) this.dispatcher.dispatch({ kind: 'changed' });
    };
    Promise.resolve(request).then(settle, settle);
    return request;
  }
}

export const serverStatus = new ServerStatus();

/** `fetch` that reports slow responses to `serverStatus`. */
export function serverFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return serverStatus.track(fetch(input, init));
}

/** Starts the server early, so it is ready by the time the user needs it. */
export function wakeServer(): void {
  if (!API_BASE_URL) return;
  serverFetch(`${API_BASE_URL}/health`).catch(() => {});
}
