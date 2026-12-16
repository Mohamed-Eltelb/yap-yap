import type { LiveSocketEvent } from '../../../electron/liveSocket';

export interface QueuedSocket {
  send(data: string | Uint8Array | Blob): void;
  onMessage(cb: (data: string) => void): void;
  closed: Promise<{ code: number; opened: boolean }>;
  close(discardPending?: boolean): void;
}

type QueueItem =
  | { kind: 'text'; data: string }
  | { kind: 'binary'; data: Uint8Array }
  | { kind: 'blob'; ready: boolean; data?: Uint8Array }
  | { kind: 'close' };

interface TransportHandle {
  sendText(text: string): void;
  sendBinary(data: Uint8Array): void;
  close(code?: number, discardPending?: boolean): void;
}

function decodeSocketDataSync(data: unknown, decoder: TextDecoder): string | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return decoder.decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return decoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return null;
}

async function decodeSocketData(data: unknown, decoder: TextDecoder): Promise<string> {
  const sync = decodeSocketDataSync(data, decoder);
  if (sync !== null) return sync;
  if (data instanceof Blob) return decoder.decode(new Uint8Array(await data.arrayBuffer()));
  return String(data ?? '');
}

export function openQueuedSocket(
  url: string,
  options?: { headers?: Record<string, string>; protocols?: string[] },
): QueuedSocket {
  let resolveClosed!: (value: { code: number; opened: boolean }) => void;
  const closed = new Promise<{ code: number; opened: boolean }>((resolve) => {
    resolveClosed = resolve;
  });

  let everOpened = false;
  let opened = false;
  let transportClosed = false;
  let transportClosing = false;
  let closeRequested = false;
  let abortRequested = false;

  const listeners: Array<(data: string) => void> = [];
  const opQueue: QueueItem[] = [];
  const decoder = new TextDecoder();
  let pendingDecode = 0;
  let recvChain = Promise.resolve();

  let transport: TransportHandle;
  let cleanupUnload: (() => void) | undefined;

  const closeTransport = (discardPending = false) => {
    if (transportClosed || (transportClosing && !discardPending)) return;
    transportClosing = true;
    if (discardPending) transport.close(1000, true);
    else transport.close(1000);
  };

  const deliverMessage = (data: string) => {
    for (const cb of [...listeners]) {
      cb(data);
    }
  };

  const flush = () => {
    while (opQueue.length > 0) {
      const head = opQueue[0];
      if (head.kind === 'close') {
        opQueue.shift();
        closeTransport();
        return;
      }
      if (!opened || transportClosed) return;
      if (head.kind === 'blob') {
        if (!head.ready) return;
        opQueue.shift();
        if (head.data) {
          transport.sendBinary(head.data);
        }
      } else if (head.kind === 'text') {
        opQueue.shift();
        transport.sendText(head.data);
      } else {
        opQueue.shift();
        transport.sendBinary(head.data);
      }
    }
  };

  const onTransportOpen = () => {
    if (transportClosed || closeRequested) return;
    everOpened = true;
    opened = true;
    flush();
  };

  const onTransportClose = (code: number) => {
    if (transportClosed) return;
    transportClosed = true;
    opened = false;
    opQueue.length = 0;
    cleanupUnload?.();
    cleanupUnload = undefined;
    resolveClosed({ code, opened: everOpened });
  };

  const apiWs = typeof window !== 'undefined' ? window.yapyap?.apiWebSocket : undefined;
  if (apiWs) {
    transport = apiWs(
      {
        url,
        ...(options?.headers !== undefined ? { headers: options.headers } : {}),
        ...(options?.protocols !== undefined ? { protocols: options.protocols } : {}),
      },
      (event: LiveSocketEvent) => {
        if (event.type === 'open') {
          onTransportOpen();
        } else if (event.type === 'message') {
          deliverMessage(event.data);
        } else if (event.type === 'close') {
          onTransportClose(event.code);
        }
      },
    );
  } else {
    let ws: WebSocket;
    try {
      ws = options?.protocols?.length ? new WebSocket(url, options.protocols) : new WebSocket(url);
      ws.binaryType = 'arraybuffer';
    } catch {
      transportClosed = true;
      resolveClosed({ code: 1006, opened: false });
      return {
        send: () => {},
        onMessage: () => {},
        closed,
        close: () => {},
      };
    }

    transport = {
      sendText: (text) => ws.send(text),
      sendBinary: (data) =>
        ws.send(data.buffer instanceof ArrayBuffer ? (data as Uint8Array<ArrayBuffer>) : new Uint8Array(data)),
      close: (code) => {
        if (code !== undefined) ws.close(code);
        else ws.close();
      },
    };

    ws.addEventListener('open', () => onTransportOpen());

    ws.addEventListener('message', (event: MessageEvent) => {
      if (transportClosed) return;
      const sync = pendingDecode === 0 ? decodeSocketDataSync(event.data, decoder) : null;
      if (sync !== null) {
        deliverMessage(sync);
        return;
      }
      pendingDecode += 1;
      recvChain = recvChain
        .then(async () => {
          if (transportClosed) return;
          const text = await decodeSocketData(event.data, decoder);
          deliverMessage(text);
        })
        .catch(() => {})
        .finally(() => {
          pendingDecode -= 1;
        });
    });

    ws.addEventListener('error', () => {
      // Errors are reported alongside the subsequent close event.
    });

    ws.addEventListener('close', (event: CloseEvent) => {
      const code = typeof event.code === 'number' ? event.code : 1005;
      if (pendingDecode > 0) {
        recvChain = recvChain.then(() => onTransportClose(code));
      } else {
        onTransportClose(code);
      }
    });
  }

  const closeSocket = (discardPending = false) => {
    if (transportClosed || abortRequested || (closeRequested && !discardPending)) return;
    // Electron can terminate a transport even if a graceful close has already begun.
    if (transportClosing && !apiWs) return;
    closeRequested = true;
    abortRequested = discardPending;
    if (discardPending || !opened || opQueue.length === 0) {
      opQueue.length = 0;
      closeTransport(discardPending);
      return;
    }
    opQueue.push({ kind: 'close' });
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onBeforeUnload = () => closeSocket(true);
    window.addEventListener('beforeunload', onBeforeUnload);
    cleanupUnload = () => {
      if (typeof window.removeEventListener === 'function') {
        window.removeEventListener('beforeunload', onBeforeUnload);
      }
    };
  }

  return {
    send(data) {
      if (closeRequested || transportClosed) return;
      if (data instanceof Blob) {
        const item: QueueItem = { kind: 'blob', ready: false };
        opQueue.push(item);
        data
          .arrayBuffer()
          .then(
            (buf) => {
              item.data = new Uint8Array(buf);
              item.ready = true;
              flush();
            },
            () => {
              item.ready = true;
              flush();
            },
          );
        return;
      }
      if (opened && opQueue.length === 0) {
        if (typeof data === 'string') {
          transport.sendText(data);
        } else {
          transport.sendBinary(data);
        }
        return;
      }
      if (typeof data === 'string') {
        opQueue.push({ kind: 'text', data });
      } else {
        opQueue.push({ kind: 'binary', data });
      }
    },

    onMessage(cb) {
      listeners.push(cb);
    },

    closed,

    close: closeSocket,
  };
}
