import { createHash } from 'node:crypto';
import http, { type IncomingHttpHeaders } from 'node:http';
import net, { type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createLiveSocketManager, type LiveSocketEvent } from '../../electron/liveSocket';
import { startDeepgramLive } from '../services/live/deepgram';
import { LIVE_FINISH_TIMEOUT_MS, transcribeRecording } from '../services/live/transcribe';
import { createDefaultProviders } from '../services/providers/catalog';

interface Frame {
  opcode: number;
  payload: Buffer;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    const mask = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskLen;
    const raw = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (mask) {
      for (let i = 0; i < raw.length; i++) {
        raw[i] ^= mask[i % 4];
      }
    }
    frames.push({ opcode, payload: raw });
    offset = cursor + payloadLen;
  }
  return { frames, rest: buffer.subarray(offset) };
}

interface TestWsServer {
  url: string;
  headersList: IncomingHttpHeaders[];
  received: Array<{ opcode: number; payload: Buffer }>;
  closeCodes: number[];
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  pauseReading(): void;
  dropConnections(): void;
  close(): Promise<void>;
}

async function startWsServer(onRequest?: http.RequestListener, onFrame?: (frame: Frame, reply: (value: unknown) => void) => void): Promise<TestWsServer> {
  const headersList: IncomingHttpHeaders[] = [];
  const received: Array<{ opcode: number; payload: Buffer }> = [];
  const closeCodes: number[] = [];
  const sockets = new Set<Duplex>();

  const server = http.createServer(onRequest);
  server.on('upgrade', (req, socket) => {
    headersList.push(req.headers);
    sockets.add(socket);
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeFrames(pending);
      pending = decoded.rest;
      for (const frame of decoded.frames) {
        if (frame.opcode === 0x8) {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1005;
          closeCodes.push(code);
          const reply = Buffer.alloc(2);
          reply.writeUInt16BE(code === 1005 ? 1000 : code, 0);
          socket.end(encodeFrame(0x8, reply));
        } else if (frame.opcode === 0x9) {
          socket.write(encodeFrame(0xA, frame.payload));
        } else {
          received.push(frame);
          onFrame?.(frame, (value) => socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(value)))));
        }
      }
    });
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address');
  }

  return {
    url: `ws://127.0.0.1:${address.port}`,
    headersList,
    received,
    closeCodes,
    sendText(text: string) {
      for (const s of sockets) s.write(encodeFrame(0x1, Buffer.from(text, 'utf8')));
    },
    sendBinary(bytes: Uint8Array) {
      for (const s of sockets) s.write(encodeFrame(0x2, Buffer.from(bytes)));
    },
    pauseReading() {
      for (const socket of sockets) socket.pause();
    },
    dropConnections() {
      for (const s of sockets) s.destroy();
    },
    async close() {
      for (const s of sockets) s.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Limits all requests through this relay to a shared upload rate and adds response latency. */
async function startConstrainedLink(upstreamUrl: string, uploadBytesPerSecond: number, responseDelayMs: number) {
  const clients = new Set<Socket>();
  let nextUploadAt = 0;
  const target = new URL(upstreamUrl);
  const server = net.createServer((client) => {
    clients.add(client);
    const upstream = net.connect(Number(target.port), target.hostname);
    const cancellation = new AbortController();
    const { signal } = cancellation;
    client.once('close', () => {
      cancellation.abort();
      upstream.destroy();
      clients.delete(client);
    });
    upstream.once('close', () => client.destroy());

    void pipeline(client, async function* (source) {
      for await (const bytes of source) {
        const chunk = bytes as Buffer;
        for (let offset = 0; offset < chunk.length; offset += 1024) {
          const slice = chunk.subarray(offset, offset + 1024);
          const now = performance.now();
          nextUploadAt = Math.max(nextUploadAt, now) + slice.length * 1000 / uploadBytesPerSecond;
          await delay(Math.max(0, nextUploadAt - now), undefined, { signal });
          yield slice;
        }
      }
    }, upstream).catch(() => client.destroy());

    void pipeline(upstream, async function* (source) {
      for await (const bytes of source) {
        await delay(responseDelayMs, undefined, { signal });
        yield bytes;
      }
    }, client).catch(() => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      for (const client of clients) client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('live transcription over a constrained local link', () => {
  const closeAfterTest: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.unstubAllGlobals();
    while (closeAfterTest.length) await closeAfterTest.pop()!();
  });

  async function session(bytesPerSecond: number, finalResponse: boolean, uploadMode: 'answer' | 'stall' | 'reject' = 'answer') {
    const uploads: Buffer[] = [];
    let uploadStartedAt = 0;
    let uploadClosed = false;
    const server = await startWsServer((request, response) => {
      if (request.url === '/background-load') {
        request.on('end', () => { response.writeHead(204).end(); });
        request.resume();
        return;
      }
      uploadStartedAt = performance.now();
      response.on('close', () => { uploadClosed = true; });
      const chunks: Buffer[] = [];
      request.on('error', () => {});
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        uploads.push(Buffer.concat(chunks));
        if (uploadMode === 'reject') {
          response.writeHead(503).end(JSON.stringify({ message: 'Local provider unavailable' }));
        } else if (uploadMode === 'answer') {
          response.end(JSON.stringify({
            results: { channels: [{ alternatives: [{ transcript: 'Full recording recovered' }] }] },
          }));
        }
      });
    }, (frame, reply) => {
      if (finalResponse && frame.opcode === 1 && JSON.parse(frame.payload.toString()).type === 'CloseStream') {
        reply({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'Live result' }] } });
        reply({ type: 'Metadata' });
      }
    });
    closeAfterTest.push(server.close);
    const link = await startConstrainedLink(server.url, bytesPerSecond, 200);
    closeAfterTest.push(link.close);
    vi.stubGlobal('window', {
      yapyap: {
        apiWebSocket(req: { url: string; headers?: Record<string, string>; protocols?: string[] }, onEvent: (event: LiveSocketEvent) => void) {
          const manager = createLiveSocketManager((_id, event) => onEvent(event));
          manager.open('test', req.url, req.headers, req.protocols);
          return {
            sendText: (text: string) => manager.sendText('test', text),
            sendBinary: (bytes: Uint8Array) => manager.sendBinary('test', bytes),
            close: (code?: number, discardPending?: boolean) => manager.close('test', code, discardPending),
          };
        },
      },
    });
    const provider = { ...createDefaultProviders().deepgram, baseUrl: link.url, apiKey: 'local-test' };
    const live = startDeepgramLive(provider)!;
    return { server, uploads, provider, live, uploadStartedAt: () => uploadStartedAt, uploadClosed: () => uploadClosed };
  }

  it('keeps the live path on a slow link when its remaining audio fits within the deadline', async () => {
    const { live, provider, uploads, server } = await session(16_000, true);
    const frames = Array.from({ length: 6 }, (_, index) => Buffer.alloc(1024, index + 1));
    for (const frame of frames) {
      live.push(new Blob([new Uint8Array(frame)]));
      await delay(100);
    }
    const recording = new Blob(frames.map((frame) => new Uint8Array(frame)), { type: 'audio/webm' });

    await expect(transcribeRecording(live, recording, provider)).resolves.toEqual({ text: 'Live result', live: true });
    expect(uploads).toHaveLength(0);
    expect(server.received.filter((frame) => frame.opcode === 2).map((frame) => frame.payload)).toEqual(frames);
  });

  it('uses one byte-for-byte upload after live exceeds the deadline on a saturated link', async () => {
    const { live, provider, uploads, uploadStartedAt } = await session(4000, true);
    const original = new Uint8Array(20_000).fill(42);
    const recording = new Blob([original], { type: 'audio/webm' });
    const background = fetch(`${provider.baseUrl}/background-load`, {
      method: 'POST',
      body: new Uint8Array(12_000),
    });
    void background.catch(() => {});
    live.push(recording);
    const started = performance.now();

    await expect(transcribeRecording(live, recording, provider)).resolves.toEqual({ text: 'Full recording recovered', live: false });
    await expect(background).resolves.toMatchObject({ status: 204 });
    expect(uploadStartedAt() - started).toBeGreaterThanOrEqual(LIVE_FINISH_TIMEOUT_MS - 100);
    expect(uploads).toEqual([Buffer.from(original)]);
  }, 20_000);

  it('reports the batch error when the live connection drops and upload also fails', async () => {
    const { live, provider, server, uploads } = await session(16_000, false, 'reject');
    const original = new Uint8Array(1024).fill(1);
    const recording = new Blob([original], { type: 'audio/webm' });
    live.push(recording);
    await waitFor(() => server.received.some((frame) => frame.opcode === 2));
    server.dropConnections();

    await expect(transcribeRecording(live, recording, provider)).rejects.toThrow('Local provider unavailable');
    expect(uploads).toEqual([Buffer.from(original)]);
  });

  it('cancels a stalled fallback request after the live connection is lost', async () => {
    const { live, provider, server, uploadStartedAt, uploadClosed } = await session(16_000, false, 'stall');
    const recording = new Blob([new Uint8Array(1024)], { type: 'audio/webm' });
    live.push(recording);
    await waitFor(() => server.received.some((frame) => frame.opcode === 2));
    server.dropConnections();
    const controller = new AbortController();
    const result = transcribeRecording(live, recording, provider, {}, controller.signal);
    void result.catch(() => {});
    await waitFor(() => uploadStartedAt() > 0);

    controller.abort();

    await waitFor(uploadClosed);
    await expect(result).resolves.toEqual({ text: '', live: false });
  });
});

describe('createLiveSocketManager', () => {
  const servers: TestWsServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close();
    }
  });

  it('sends custom headers during the upgrade handshake', async () => {
    const server = await startWsServer();
    servers.push(server);

    const events: Array<{ id: string; event: LiveSocketEvent }> = [];
    const manager = createLiveSocketManager((id, event) => events.push({ id, event }));

    manager.open('s1', server.url, { Authorization: 'Bearer k', 'xi-api-key': 'x' });

    await waitFor(() => events.some((e) => e.event.type === 'open'));

    expect(server.headersList).toHaveLength(1);
    expect(server.headersList[0].authorization).toBe('Bearer k');
    expect(server.headersList[0]['xi-api-key']).toBe('x');
    expect(events[0]).toEqual({ id: 's1', event: { type: 'open' } });

    manager.closeAll();
    await waitFor(() => events.some((e) => e.event.type === 'close'));
  });

  it('delivers text and binary frames and decodes server binary JSON to string', async () => {
    const server = await startWsServer();
    servers.push(server);

    const events: Array<{ id: string; event: LiveSocketEvent }> = [];
    const manager = createLiveSocketManager((id, event) => events.push({ id, event }));

    manager.open('s1', server.url);
    await waitFor(() => events.some((e) => e.event.type === 'open'));

    const binaryOut = new Uint8Array([1, 2, 3, 4]);
    manager.sendText('s1', '{"hello":"world"}');
    manager.sendBinary('s1', binaryOut);

    await waitFor(() => server.received.length === 2);
    expect(server.received[0].opcode).toBe(0x1);
    expect(server.received[0].payload.toString('utf8')).toBe('{"hello":"world"}');
    expect(server.received[1].opcode).toBe(0x2);
    expect(new Uint8Array(server.received[1].payload)).toEqual(binaryOut);

    server.sendText('{"type":"text"}');
    server.sendBinary(new TextEncoder().encode('{"type":"binary-json"}'));

    await waitFor(() => events.filter((e) => e.event.type === 'message').length === 2);
    const messages = events
      .filter((e): e is { id: string; event: { type: 'message'; data: string } } => e.event.type === 'message')
      .map((e) => e.event.data);
    expect(messages).toEqual(['{"type":"text"}', '{"type":"binary-json"}']);

    manager.closeAll();
    await waitFor(() => events.some((e) => e.event.type === 'close'));
  });

  it('closeAll closes every open socket', async () => {
    const server = await startWsServer();
    servers.push(server);

    const events: Array<{ id: string; event: LiveSocketEvent }> = [];
    const manager = createLiveSocketManager((id, event) => events.push({ id, event }));

    manager.open('s1', server.url);
    await waitFor(() => events.some((e) => e.event.type === 'open'));

    manager.closeAll();

    // Sockets in the process of terminating ignore later sends.
    manager.sendText('s1', 'should-not-send');

    await waitFor(() => events.some((e) => e.event.type === 'close'));
    expect(server.closeCodes).toHaveLength(0);
    expect(server.received).toHaveLength(0);
    const closeEvent = events.find((e) => e.event.type === 'close');
    expect(closeEvent?.event).toMatchObject({ type: 'close', code: 1006 });
  });

  it('terminates an aborted upload without sending a graceful close frame', async () => {
    const server = await startWsServer();
    servers.push(server);
    const events: LiveSocketEvent[] = [];
    const manager = createLiveSocketManager((_id, event) => events.push(event));
    manager.open('s1', server.url);
    await waitFor(() => events.some((event) => event.type === 'open'));

    server.pauseReading();
    let bufferedOnAbort = 0;
    const terminate = WebSocket.prototype.terminate;
    const termination = vi.spyOn(WebSocket.prototype, 'terminate').mockImplementation(function (this: WebSocket) {
      bufferedOnAbort = this.bufferedAmount;
      terminate.call(this);
    });
    try {
      const frame = new Uint8Array(512 * 1024);
      for (let i = 0; i < 32; i++) manager.sendBinary('s1', frame);
      manager.close('s1', 1000, true);
      await waitFor(() => events.some((event) => event.type === 'close'));

      expect(bufferedOnAbort).toBeGreaterThan(0);
      expect(events.at(-1)).toMatchObject({ type: 'close', code: 1006 });
      expect(server.closeCodes).toHaveLength(0);
    } finally {
      termination.mockRestore();
      manager.closeAll();
    }
  });

  it('suppresses stale close events when reopening the same socket id', async () => {
    const server = await startWsServer();
    servers.push(server);

    const events: Array<{ id: string; event: LiveSocketEvent }> = [];
    const manager = createLiveSocketManager((id, event) => events.push({ id, event }));

    manager.open('s1', server.url);
    await waitFor(() => events.filter((e) => e.event.type === 'open').length === 1);

    manager.open('s1', server.url);
    await waitFor(() => events.filter((e) => e.event.type === 'open').length === 2);
    // Wait for the superseded socket's close frame round-trip to finish.
    await waitFor(() => server.closeCodes.length === 1);
    await new Promise((r) => setTimeout(r, 20));

    expect(events.filter((e) => e.event.type === 'close')).toHaveLength(0);

    manager.closeAll();
    await waitFor(() => events.filter((e) => e.event.type === 'close').length === 1);
    expect(events.filter((e) => e.event.type === 'close')).toHaveLength(1);
  });
});
