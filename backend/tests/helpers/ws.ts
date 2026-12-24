/**
 * Shared WebSocket test helpers with FRAME REPLAY.
 *
 * Root cause these helpers fix (intermittent "Timed out waiting for WS
 * message" flakes in the system/acceptance suites):
 *
 *   const wsA = await openSocket(tokenA);      // resolves on 'open'
 *   const wsB = await openSocket(tokenB);      // <- window starts here
 *   await waitForMessage(wsA, isHandshakeAck); // <- listener attached here
 *
 * The server's `handshake_ack` needs only a few DB round-trips, so it can
 * arrive while the test is still awaiting `openSocket` for the SECOND
 * socket. Node's EventEmitter silently drops events with no listeners, so
 * the frame is lost forever and the later `waitForMessage` times out
 * (8–10 s). Under a full-suite run the second connect is slowed by runner
 * load, which is why the suites flake together but pass when run alone.
 *
 * Fix: `openSocket` pre-attaches ONE permanent message dispatcher that
 * parses and buffers every frame from the moment the socket is
 * constructed. `waitForMessage` first scans that replay log for a match
 * (consuming it), and only then falls back to a live listener. Frames can
 * no longer be lost, regardless of how test authors interleave awaits.
 *
 * Consumed frames are removed from the log so a later waiter cannot
 * re-match an already-delivered frame (each frame is delivered to exactly
 * one waiter — matches the one-waiter-per-event usage in these suites).
 */
import WebSocket from 'ws';

interface FrameLog {
  frames: unknown[];
}

/** Per-socket replay logs; keyed weakly so logs die with their sockets. */
const frameLogs = new WeakMap<WebSocket, FrameLog>();

/** Try to apply a predicate defensively — frames may be any JSON value. */
function matches(frame: unknown, predicate: (msg: any) => boolean): boolean {
  try {
    return predicate(frame);
  } catch {
    return false;
  }
}

/**
 * Open an authenticated WS connection. Every incoming frame is buffered
 * from construction time, so `waitForMessage` never misses early frames
 * (e.g. `handshake_ack` racing the caller's next await).
 */
export function openSocket(
  wsUrl: string,
  token: string,
  timeoutMs = 10000,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    const log: FrameLog = { frames: [] };
    frameLogs.set(ws, log);

    // Permanent dispatcher — registered BEFORE 'open' can possibly fire,
    // so no frame can slip through before waiters attach.
    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        log.frames.push(JSON.parse(raw.toString()));
      } catch {
        /* ignore non-JSON frames */
      }
    });

    const timer = setTimeout(
      () => reject(new Error('WS connect timeout')),
      timeoutMs,
    );
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Resolve with the first frame matching `predicate`: either one already
 * buffered in the replay log (consumed on match) or a future live frame.
 */
export function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
  timeoutMs = 10000,
): Promise<any> {
  const log = frameLogs.get(ws);

  // Replay pass: the frame may have arrived before this call.
  if (log) {
    const idx = log.frames.findIndex((frame) => matches(frame, predicate));
    if (idx !== -1) {
      const [frame] = log.frames.splice(idx, 1);
      return Promise.resolve(frame);
    }
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Timed out waiting for WS message')),
      timeoutMs,
    );
    ws.on('message', (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString()) as unknown;
        if (matches(msg, predicate)) {
          clearTimeout(timer);
          // Consume from the log so later waiters cannot re-match it.
          if (log) {
            const i = log.frames.indexOf(msg);
            if (i !== -1) log.frames.splice(i, 1);
          }
          resolve(msg);
        }
      } catch {
        /* ignore non-JSON frames */
      }
    });
    ws.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
