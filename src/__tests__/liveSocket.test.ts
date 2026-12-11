import { createHash } from 'node:crypto';
import http, { type IncomingHttpHeaders } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createLiveSocketManager, type LiveSocketEvent } from '../../electron/liveSocket';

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
  close(): Promise<void>;
}

async function startWsServer(): Promise<TestWsServer> {
  const headersList: IncomingHttpHeaders[] = [];
  const received: Array<{ opcode: number; payload: Buffer }> = [];
  const closeCodes: number[] = [];
  const sockets = new Set<Duplex>();

  const server = http.createServer();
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
    async close() {
      for (const s of sockets) s.destroy();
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

    // Removed from active map immediately so later sends are ignored
    manager.sendText('s1', 'should-not-send');

    await waitFor(() => events.some((e) => e.event.type === 'close'));
    await waitFor(() => server.closeCodes.length === 1);
    expect(server.closeCodes[0]).toBe(1000);
    expect(server.received).toHaveLength(0);
    const closeEvent = events.find((e) => e.event.type === 'close');
    expect(closeEvent?.event).toMatchObject({ type: 'close', code: 1000 });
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
