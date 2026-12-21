import { ServerStatus, SLOW_REQUEST_MS } from './server-status';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => Promise.resolve().then(() => Promise.resolve());

describe('ServerStatus', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stays quiet when a request finishes before the threshold', async () => {
    const status = new ServerStatus();
    const changed = jest.fn();
    status.dispatcher.add(changed);
    const req = deferred();
    status.track(req.promise);

    jest.advanceTimersByTime(SLOW_REQUEST_MS - 1);
    req.resolve();
    await flush();
    jest.advanceTimersByTime(SLOW_REQUEST_MS);

    expect(status.starting).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('reports starting while a slow request is pending', async () => {
    const status = new ServerStatus();
    const req = deferred();
    status.track(req.promise);

    jest.advanceTimersByTime(SLOW_REQUEST_MS);
    expect(status.starting).toBe(true);

    req.resolve();
    await flush();
    expect(status.starting).toBe(false);
  });

  it('stays starting until every slow request settles', async () => {
    const status = new ServerStatus();
    const changed = jest.fn();
    status.dispatcher.add(changed);
    const a = deferred();
    const b = deferred();
    status.track(a.promise);
    status.track(b.promise).catch(() => {});

    jest.advanceTimersByTime(SLOW_REQUEST_MS);
    a.resolve();
    await flush();
    expect(status.starting).toBe(true);

    b.reject(new Error('offline'));
    await flush();
    expect(status.starting).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
