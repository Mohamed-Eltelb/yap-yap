import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSocketEvent } from '../../../electron/liveSocket';
import { openQueuedSocket } from '../../services/live/socket';
import { FakeWebSocket } from './fakeWebSocket';

describe('openQueuedSocket', () => {
  beforeEach(() => {
    FakeWebSocket.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('queues sends until open, preserving order across Blobs and strings', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const socket = openQueuedSocket('wss://example.com/listen');
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();

    const blobA = new Blob([new Uint8Array([10, 20, 30])]);
    socket.send(blobA);
    socket.send('CloseStream');

    expect(ws.sent).toHaveLength(0);

    ws.open();
    await new Promise((r) => setTimeout(r, 10));

    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[0]).toBeInstanceOf(Uint8Array);
    expect(Array.from(ws.sent[0] as Uint8Array)).toEqual([10, 20, 30]);
    expect(ws.sent[1]).toBe('CloseStream');
  });

  it('preserves Blob before CloseStream and close() after socket is already open', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const socket = openQueuedSocket('wss://example.com/listen');
    const ws = FakeWebSocket.instances[0];
    ws.open();

    const blobA = new Blob([new Uint8Array([1, 2, 3])]);
    socket.send(blobA);
    socket.send('CloseStream');
    socket.close();

    // Must not send CloseStream or close before Blob A finishes reading
    expect(ws.sent).toHaveLength(0);
    expect(ws.closeCalls).toHaveLength(0);

    const closed = await socket.closed;
    expect(ws.sent).toHaveLength(2);
    expect(Array.from(ws.sent[0] as Uint8Array)).toEqual([1, 2, 3]);
    expect(ws.sent[1]).toBe('CloseStream');
    expect(ws.closeCalls).toHaveLength(1);
    expect(closed).toEqual({ code: 1000, opened: true });
  });

  it('discards unread audio when cancelling an open socket', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
    const socket = openQueuedSocket('wss://example.com/listen');
    const ws = FakeWebSocket.instances[0];
    ws.open();
    socket.send(new Blob([new Uint8Array([1, 2, 3])]));
    socket.send('CloseStream');

    socket.close();
    expect(ws.closeCalls).toHaveLength(0);
    socket.close(true);

    expect(ws.closeCalls).toHaveLength(1);
    await socket.closed;
    expect(ws.sent).toEqual([]);
  });

  it('uses window.yapyap.apiWebSocket with headers when available', async () => {
    const sendText = vi.fn();
    const sendBinary = vi.fn();
    const close = vi.fn();
    let emit: ((event: LiveSocketEvent) => void) | undefined;

    const apiWebSocket = vi.fn(
      (
        _req: { url: string; headers?: Record<string, string>; protocols?: string[] },
        onEvent: (event: LiveSocketEvent) => void,
      ) => {
        emit = onEvent;
        return { sendText, sendBinary, close };
      },
    );

    vi.stubGlobal('window', {
      yapyap: {
        isElectron: true,
        platform: 'win32',
        apiWebSocket,
      },
    });

    const socket = openQueuedSocket('wss://api.deepgram.com/v1/listen', {
      headers: { Authorization: 'Token secret' },
    });

    const received: string[] = [];
    socket.onMessage((data) => received.push(data));

    expect(apiWebSocket).toHaveBeenCalledWith(
      { url: 'wss://api.deepgram.com/v1/listen', headers: { Authorization: 'Token secret' } },
      expect.any(Function),
    );

    const chunk = new Uint8Array([7, 8]);
    socket.send('hello');
    socket.send(chunk);
    expect(sendText).not.toHaveBeenCalled();
    expect(sendBinary).not.toHaveBeenCalled();

    emit!({ type: 'open' });
    expect(sendText).toHaveBeenCalledWith('hello');
    expect(sendBinary).toHaveBeenCalledWith(chunk);

    emit!({ type: 'message', data: '{"transcript":"hi"}' });
    expect(received).toEqual(['{"transcript":"hi"}']);

    emit!({ type: 'close', code: 1000, reason: '' });
    await expect(socket.closed).resolves.toEqual({ code: 1000, opened: true });
  });

  it('falls back to browser WebSocket with protocols and decodes Blob messages', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const socket = openQueuedSocket('wss://api.openai.com/v1/realtime', {
      protocols: ['realtime', 'openai-insecure-api-key.sk-test'],
    });
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('wss://api.openai.com/v1/realtime');
    expect(ws.protocols).toEqual(['realtime', 'openai-insecure-api-key.sk-test']);

    const received: string[] = [];
    socket.onMessage((data) => received.push(data));

    ws.open();
    ws.message(new Blob(['{"ok":true}']));
    ws.close(1000);

    const closed = await socket.closed;
    expect(received).toEqual(['{"ok":true}']);
    expect(closed).toEqual({ code: 1000, opened: true });
  });

  it('close is idempotent and suppresses later sends', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const socket = openQueuedSocket('wss://example.com/ws');
    const ws = FakeWebSocket.instances[0];
    ws.open();

    socket.send('before');
    socket.close();
    socket.close();
    socket.send('after');

    expect(ws.sent).toEqual(['before']);
    expect(ws.closeCalls).toHaveLength(1);
    await expect(socket.closed).resolves.toEqual({ code: 1000, opened: true });
  });

  it('closes an open socket on window beforeunload and removes the listener once closed', async () => {
    const winTarget = new EventTarget();
    const addSpy = vi.spyOn(winTarget, 'addEventListener');
    const removeSpy = vi.spyOn(winTarget, 'removeEventListener');
    vi.stubGlobal('window', winTarget);
    vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);

    const socket = openQueuedSocket('wss://example.com/ws');
    const ws = FakeWebSocket.instances[0];
    ws.open();

    expect(addSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));
    const registeredListener = addSpy.mock.calls.find(([type]) => type === 'beforeunload')?.[1];

    winTarget.dispatchEvent(new Event('beforeunload'));
    expect(ws.closeCalls).toHaveLength(1);

    await expect(socket.closed).resolves.toEqual({ code: 1000, opened: true });
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', registeredListener);
  });
});
