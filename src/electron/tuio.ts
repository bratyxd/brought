/**
 * Zero-dependency Node.js TUIO 1.1 UDP receiver, UDP sender, and RFC 6455 WebSocket relay.
 *
 * Uses only Node built-ins (`node:dgram`, `node:http`, `node:crypto`, `node:net`)
 * alongside `brought/wall`'s pure-TS OSC 1.0 / TUIO 1.1 codecs — zero native addons.
 */
import { createHash } from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { TuioBridgeStatus, TuioCursor, TuioFrame } from '../wall/types.js';
import { TuioParser, encodeTuio2DCurBundle } from '../wall/tuio.js';

export type {
  BroughtDesktopHubBridge,
  BroughtDesktopTuioBridge,
  BroughtHubConfig,
  BroughtHubMessage,
  BroughtTuioConfig,
  TuioBlob,
  TuioBridgeStatus,
  TuioCursor,
  TuioFrame,
  TuioObject,
  TuioProfile,
} from '../wall/types.js';

// ── TUIO 1.1 UDP Receiver ───────────────────────────────────────────────

/** Options for {@link createTuioUdpReceiver}. */
export interface TuioUdpReceiverOptions {
  /** UDP listen port. Defaults to `3333`. Pass `0` for an OS-assigned ephemeral port. */
  readonly port?: number;
  /** UDP bind host. Defaults to `'0.0.0.0'`. */
  readonly host?: string;
  /** Enable `SO_REUSEADDR` on the UDP socket. Defaults to `true`. */
  readonly reuseAddr?: boolean;
  /** Expire stale contacts after this many ms (`0` disables). Defaults to `3000`. */
  readonly cursorTimeoutMs?: number;
  /** Sender restart timeout in ms (`0` disables). Defaults to `2000`. */
  readonly staleSenderResetMs?: number;
  /** Interval in ms for background stale-cursor pruning (`0` disables). Defaults to `500`. */
  readonly pruneIntervalMs?: number;
  /** Clamp cursor coordinates to `[0, 1]`. Defaults to `false`. */
  readonly clampCoords?: boolean;
  /** Optional callback invoked for every committed {@link TuioFrame}. */
  readonly onFrame?: (frame: TuioFrame) => void;
  /** Optional callback invoked on socket or OSC decode errors. */
  readonly onError?: (error: Error) => void;
}

/** Bound address returned by {@link TuioUdpReceiver.start}. */
export interface TuioUdpBindInfo {
  readonly port: number;
  readonly host: string;
}

/** Handle returned by {@link createTuioUdpReceiver}. */
export interface TuioUdpReceiver {
  readonly parser: TuioParser;
  /** Binds the UDP socket and begins receiving TUIO 1.1 OSC packets. */
  start(): Promise<TuioUdpBindInfo>;
  /** Stops the UDP socket and clears pruning timers (idempotent). */
  stop(): Promise<void>;
  /** Subscribes to committed {@link TuioFrame}s. Returns an unsubscribe callback. */
  onFrame(listener: (frame: TuioFrame) => void): () => void;
  /** Returns current live receiver diagnostics. */
  getStatus(): TuioBridgeStatus;
}

/**
 * Creates a zero-dependency `node:dgram` TUIO 1.1 UDP receiver (default `0.0.0.0:3333`).
 */
export function createTuioUdpReceiver(
  options: TuioUdpReceiverOptions = {},
): TuioUdpReceiver {
  const configuredPort = options.port ?? 3333;
  const configuredHost = options.host ?? '0.0.0.0';
  const reuseAddr = options.reuseAddr ?? true;
  const cursorTimeoutMs = options.cursorTimeoutMs ?? 3000;
  const pruneIntervalMs = options.pruneIntervalMs ?? 500;

  const listeners = new Set<(frame: TuioFrame) => void>();
  if (options.onFrame) {
    listeners.add(options.onFrame);
  }

  let packetsReceived = 0;
  let framesEmitted = 0;
  let lastFrameAt: number | null = null;
  let listening = false;
  let boundPort: number | null = null;
  let boundHost: string | null = null;
  let socket: dgram.Socket | null = null;
  let pruneTimer: ReturnType<typeof setInterval> | null = null;

  const emitFrame = (frame: TuioFrame): void => {
    framesEmitted += 1;
    lastFrameAt = frame.timestamp;
    for (const listener of Array.from(listeners)) {
      listener(frame);
    }
  };

  const parser = new TuioParser({
    cursorTimeoutMs,
    staleSenderResetMs: options.staleSenderResetMs ?? 2000,
    clampCoords: options.clampCoords ?? false,
    onFrame: emitFrame,
  });

  const start = (): Promise<TuioUdpBindInfo> => {
    if (listening && boundPort !== null && boundHost !== null) {
      return Promise.resolve({ port: boundPort, host: boundHost });
    }

    return new Promise<TuioUdpBindInfo>((resolve, reject) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr });
      socket = sock;

      const onBindError = (err: Error): void => {
        sock.removeAllListeners();
        try {
          sock.close();
        } catch {
          // Ignore close error on failed bind.
        }
        if (socket === sock) {
          socket = null;
        }
        reject(err);
      };

      sock.once('error', onBindError);

      sock.on('message', (msg: Buffer) => {
        packetsReceived += 1;
        try {
          parser.feedBuffer(msg);
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          options.onError?.(error);
        }
      });

      sock.bind(configuredPort, configuredHost, () => {
        sock.removeListener('error', onBindError);
        sock.on('error', (err) => {
          options.onError?.(err);
        });

        const addr = sock.address();
        listening = true;
        boundPort = addr.port;
        boundHost = addr.address;

        if (cursorTimeoutMs > 0 && pruneIntervalMs > 0) {
          pruneTimer = setInterval(() => {
            parser.pruneStale();
          }, pruneIntervalMs);
          pruneTimer.unref();
        }

        resolve({ port: addr.port, host: addr.address });
      });
    });
  };

  const stop = (): Promise<void> => {
    if (pruneTimer !== null) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }

    const current = socket;
    socket = null;
    listening = false;
    boundPort = null;
    boundHost = null;

    if (!current) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      try {
        current.close(() => {
          resolve();
        });
      } catch {
        resolve();
      }
    });
  };

  const onFrame = (listener: (frame: TuioFrame) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getStatus = (): TuioBridgeStatus => ({
    enabled: true,
    listening,
    udpPort: boundPort,
    udpHost: boundHost,
    wsPort: null,
    packetsReceived,
    framesEmitted,
    activeCursors: parser.getActiveCursors().length,
    lastFrameAt,
  });

  return {
    parser,
    start,
    stop,
    onFrame,
    getStatus,
  };
}

// ── TUIO 1.1 UDP Sender ─────────────────────────────────────────────────

/** Options for {@link createTuioUdpSender}. */
export interface TuioUdpSenderOptions {
  /** Destination host. Defaults to `'127.0.0.1'`. */
  readonly host?: string;
  /** Destination UDP port. Defaults to `3333`. */
  readonly port?: number;
  /** Optional TUIO `source` identifier string included in bundles. */
  readonly source?: string;
}

/** Per-send overrides for {@link TuioUdpSender.send2DCurFrame}. */
export interface SendTuio2DCurOptions {
  readonly port?: number;
  readonly host?: string;
  readonly source?: string;
  readonly aliveIds?: readonly number[];
}

/** Handle returned by {@link createTuioUdpSender}. */
export interface TuioUdpSender {
  /** Sends a pre-encoded OSC/TUIO binary payload via UDP. */
  sendBuffer(buffer: Uint8Array, port?: number, host?: string): Promise<void>;
  /** Encodes and sends a `/tuio/2Dcur` frame bundle, returning the `fseq` used. */
  send2DCurFrame(
    cursors: readonly TuioCursor[],
    fseq?: number,
    options?: SendTuio2DCurOptions,
  ): Promise<number>;
  /** Sends a `/tuio/2Dcur` keepalive bundle (`fseq = -1`). */
  sendKeepalive(cursors?: readonly TuioCursor[], options?: SendTuio2DCurOptions): Promise<void>;
  /** Closes the underlying UDP socket (idempotent). */
  close(): Promise<void>;
}

/**
 * Creates a zero-dependency `node:dgram` TUIO 1.1 UDP sender (useful for simulators,
 * test harnesses, and wall-sensor relays).
 */
export function createTuioUdpSender(
  options: TuioUdpSenderOptions = {},
): TuioUdpSender {
  const defaultHost = options.host ?? '127.0.0.1';
  const defaultPort = options.port ?? 3333;
  const defaultSource = options.source;

  let socket: dgram.Socket | null = dgram.createSocket('udp4');
  let closed = false;
  let nextFseq = 1;

  const ensureSocket = (): dgram.Socket => {
    if (closed || socket === null) {
      throw new Error('TuioUdpSender has been closed.');
    }
    return socket;
  };

  const sendBuffer = (
    buffer: Uint8Array,
    port: number = defaultPort,
    host: string = defaultHost,
  ): Promise<void> => {
    const sock = ensureSocket();
    return new Promise<void>((resolve, reject) => {
      sock.send(buffer, 0, buffer.byteLength, port, host, (err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  };

  const send2DCurFrame = async (
    cursors: readonly TuioCursor[],
    fseq?: number,
    sendOptions: SendTuio2DCurOptions = {},
  ): Promise<number> => {
    const seq = fseq ?? nextFseq++;
    if (fseq !== undefined && fseq >= nextFseq && fseq < 0x7fffffff) {
      nextFseq = fseq + 1;
    }
    const bundle = encodeTuio2DCurBundle({
      fseq: seq,
      cursors,
      aliveIds: sendOptions.aliveIds,
      source: sendOptions.source ?? defaultSource,
    });
    await sendBuffer(bundle, sendOptions.port, sendOptions.host);
    return seq;
  };

  const sendKeepalive = async (
    cursors: readonly TuioCursor[] = [],
    sendOptions: SendTuio2DCurOptions = {},
  ): Promise<void> => {
    const bundle = encodeTuio2DCurBundle({
      fseq: -1,
      cursors,
      aliveIds: sendOptions.aliveIds,
      source: sendOptions.source ?? defaultSource,
    });
    await sendBuffer(bundle, sendOptions.port, sendOptions.host);
  };

  const close = (): Promise<void> => {
    if (closed || socket === null) {
      closed = true;
      return Promise.resolve();
    }
    closed = true;
    const current = socket;
    socket = null;
    return new Promise<void>((resolve) => {
      try {
        current.close(() => resolve());
      } catch {
        resolve();
      }
    });
  };

  return {
    sendBuffer,
    send2DCurFrame,
    sendKeepalive,
    close,
  };
}

// ── Zero-Dep RFC 6455 TUIO WebSocket Relay ──────────────────────────────

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_MAX_CLIENT_FRAME_BYTES = 1024 * 1024;

function encodeWsFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Options for {@link createTuioWebSocketRelay}. */
export interface TuioWebSocketRelayOptions {
  /** TCP listen port. Defaults to `3334`. Pass `0` for an ephemeral port. */
  readonly port?: number;
  /** Bind address. Defaults to `'127.0.0.1'`. */
  readonly host?: string;
  /** Optional callback invoked on server or client errors. */
  readonly onError?: (error: Error) => void;
}

/** Bound info returned by {@link TuioWebSocketRelay.start}. */
export interface TuioWebSocketRelayInfo {
  readonly port: number;
  readonly host: string;
  readonly url: string;
}

/** Handle returned by {@link createTuioWebSocketRelay}. */
export interface TuioWebSocketRelay {
  /** Starts listening for RFC 6455 WebSocket upgrade connections. */
  start(): Promise<TuioWebSocketRelayInfo>;
  /** Closes all client sockets and shuts down the HTTP upgrade server (idempotent). */
  stop(): Promise<void>;
  /** Broadcasts a JSON-serialized {@link TuioFrame} to all connected WebSocket clients. */
  broadcastFrame(frame: TuioFrame): void;
  /** Broadcasts a raw binary OSC/TUIO packet to all connected WebSocket clients. */
  broadcastBinary(data: Uint8Array): void;
  /** Number of currently connected WebSocket clients. */
  getClientCount(): number;
  /** Bound TCP port, or `null` when stopped. */
  getPort(): number | null;
}

/**
 * Creates a zero-dependency RFC 6455 WebSocket relay server on `node:http` + `node:crypto`
 * for forwarding TUIO frames to standalone browser dev sessions or Playwright tests.
 */
export function createTuioWebSocketRelay(
  options: TuioWebSocketRelayOptions = {},
): TuioWebSocketRelay {
  const configuredPort = options.port ?? 3334;
  const configuredHost = options.host ?? '127.0.0.1';

  const clients = new Set<Socket>();
  let server: http.Server | null = null;
  let boundPort: number | null = null;
  let boundHost: string | null = null;

  const attachClient = (socket: Socket, initialHead: Buffer): void => {
    socket.setNoDelay(true);
    clients.add(socket);

    let pending: Buffer<ArrayBufferLike> =
      initialHead.byteLength > 0 ? Buffer.from(initialHead) : Buffer.alloc(0);

    const processFrames = (): void => {
      while (pending.byteLength >= 2) {
        const b0 = pending[0]!;
        const b1 = pending[1]!;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (pending.byteLength < 4) {
            return;
          }
          payloadLen = pending.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (pending.byteLength < 10) {
            return;
          }
          const bigLen = pending.readBigUInt64BE(2);
          if (bigLen > BigInt(WS_MAX_CLIENT_FRAME_BYTES)) {
            socket.destroy();
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        if (payloadLen > WS_MAX_CLIENT_FRAME_BYTES) {
          socket.destroy();
          return;
        }

        const maskLen = masked ? 4 : 0;
        const totalLen = offset + maskLen + payloadLen;
        if (pending.byteLength < totalLen) {
          return;
        }

        const payload = Buffer.allocUnsafe(payloadLen);
        if (masked) {
          const maskStart = offset;
          const dataStart = offset + 4;
          for (let i = 0; i < payloadLen; i++) {
            payload[i] = pending[dataStart + i]! ^ pending[maskStart + (i & 3)]!;
          }
        } else {
          pending.copy(payload, 0, offset, offset + payloadLen);
        }

        pending = pending.subarray(totalLen);

        if (opcode === 0x8) {
          // Close frame: echo close and end cleanly.
          try {
            socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
            socket.end();
          } catch {
            socket.destroy();
          }
          return;
        }
        if (opcode === 0x9) {
          // Ping frame: respond with Pong carrying the exact payload (max 125 bytes per RFC 6455).
          try {
            socket.write(encodeWsFrame(0xa, payload.subarray(0, 125)));
          } catch {
            socket.destroy();
            return;
          }
        }
      }
    };

    const cleanup = (): void => {
      clients.delete(socket);
    };

    socket.on('data', (chunk: Buffer) => {
      pending = pending.byteLength > 0 ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
      processFrames();
    });
    socket.on('close', cleanup);
    socket.on('end', cleanup);
    socket.on('error', () => {
      cleanup();
      socket.destroy();
    });

    if (pending.byteLength > 0) {
      processFrames();
    }
  };

  const start = (): Promise<TuioWebSocketRelayInfo> => {
    if (server !== null && boundPort !== null && boundHost !== null) {
      return Promise.resolve({
        port: boundPort,
        host: boundHost,
        url: `ws://${boundHost}:${boundPort}`,
      });
    }

    return new Promise<TuioWebSocketRelayInfo>((resolve, reject) => {
      const srv = http.createServer((_req, res) => {
        res.writeHead(426, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Upgrade Required');
      });

      srv.on('upgrade', (req, socket: Socket, head: Buffer) => {
        const upgradeHeader = req.headers.upgrade?.toLowerCase();
        const key = req.headers['sec-websocket-key'];
        if (upgradeHeader !== 'websocket' || typeof key !== 'string' || key.trim() === '') {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        const accept = createHash('sha1').update(`${key.trim()}${WS_MAGIC_GUID}`).digest('base64');
        socket.write(
          [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            '',
            '',
          ].join('\r\n'),
        );
        attachClient(socket, head);
      });

      const onListenError = (err: Error): void => {
        srv.removeAllListeners();
        reject(err);
      };
      srv.once('error', onListenError);

      srv.listen(configuredPort, configuredHost, () => {
        srv.removeListener('error', onListenError);
        srv.on('error', (err) => {
          options.onError?.(err);
        });

        server = srv;
        const addr = srv.address() as AddressInfo;
        boundPort = addr.port;
        boundHost = addr.address;
        const displayHost = boundHost === '0.0.0.0' || boundHost === '::' ? '127.0.0.1' : boundHost;
        resolve({
          port: boundPort,
          host: boundHost,
          url: `ws://${displayHost}:${boundPort}`,
        });
      });
    });
  };

  const stop = (): Promise<void> => {
    for (const client of Array.from(clients)) {
      try {
        client.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        client.end();
        client.destroy();
      } catch {
        // Ignore teardown socket errors.
      }
    }
    clients.clear();

    const current = server;
    server = null;
    boundPort = null;
    boundHost = null;

    if (!current) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  };

  const broadcastEncoded = (frameBuf: Buffer): void => {
    for (const client of Array.from(clients)) {
      if (client.destroyed || !client.writable) {
        clients.delete(client);
        continue;
      }
      try {
        client.write(frameBuf);
      } catch {
        clients.delete(client);
        client.destroy();
      }
    }
  };

  const broadcastFrame = (frame: TuioFrame): void => {
    if (clients.size === 0) {
      return;
    }
    const payload = Buffer.from(JSON.stringify(frame), 'utf8');
    broadcastEncoded(encodeWsFrame(0x1, payload));
  };

  const broadcastBinary = (data: Uint8Array): void => {
    if (clients.size === 0) {
      return;
    }
    broadcastEncoded(encodeWsFrame(0x2, data));
  };

  return {
    start,
    stop,
    broadcastFrame,
    broadcastBinary,
    getClientCount: () => clients.size,
    getPort: () => boundPort,
  };
}
