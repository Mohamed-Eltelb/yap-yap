export type LiveSocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: string }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string };

interface NodeWebSocketInit {
  headers?: Record<string, string>;
  protocols?: string | string[];
}

type WebSocketConstructor = new (
  url: string,
  options?: string | string[] | NodeWebSocketInit,
) => WebSocket;

interface SocketEntry {
  ws: WebSocket;
  emittedClose: boolean;
  pendingAsync: number;
  chain: Promise<void>;
}

const WS_CONNECTING = 0;
const WS_OPEN = 1;

function formatWsError(event: Event): string {
  const errEvent = event as Event & { message?: unknown; error?: unknown };
  if (typeof errEvent.message === 'string' && errEvent.message) return errEvent.message;
  if (errEvent.error instanceof Error && errEvent.error.message) return errEvent.error.message;
  if (typeof errEvent.error === 'string' && errEvent.error) return errEvent.error;
  return 'WebSocket error';
}

export function decodeSocketDataSync(data: unknown, decoder: TextDecoder): string | null {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return decoder.decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return decoder.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return null;
}

export async function decodeSocketData(data: unknown, decoder: TextDecoder): Promise<string> {
  const sync = decodeSocketDataSync(data, decoder);
  if (sync !== null) return sync;
  if (data instanceof Blob) {
    return decoder.decode(new Uint8Array(await data.arrayBuffer()));
  }
  return String(data ?? '');
}

function toArrayBufferView(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return data.buffer instanceof ArrayBuffer
    ? (data as Uint8Array<ArrayBuffer>)
    : new Uint8Array(data);
}

function closeWebSocket(ws: WebSocket, code?: number): void {
  try {
    if (ws.readyState === WS_CONNECTING || ws.readyState === WS_OPEN) {
      if (code !== undefined) ws.close(code);
      else ws.close();
    }
  } catch {
    // Ignore close errors if the socket is already closing or closed.
  }
}

export function createLiveSocketManager(
  emit: (id: string, event: LiveSocketEvent) => void,
  WebSocketImpl?: typeof WebSocket,
): {
  open(id: string, url: string, headers?: Record<string, string>, protocols?: string[]): void;
  sendText(id: string, text: string): void;
  sendBinary(id: string, data: Uint8Array): void;
  close(id: string, code?: number): void;
  closeAll(): void;
} {
  const sockets = new Map<string, SocketEntry>();
  const decoder = new TextDecoder();

  return {
    open(id, url, headers, protocols) {
      const existing = sockets.get(id);
      if (existing) {
        sockets.delete(id);
        existing.emittedClose = true;
        closeWebSocket(existing.ws, 1000);
      }

      const Ctor = (WebSocketImpl ?? globalThis.WebSocket) as unknown as WebSocketConstructor;
      const hasHeaders = headers !== undefined && Object.keys(headers).length > 0;
      const hasProtocols = protocols !== undefined && protocols.length > 0;

      let ws: WebSocket;
      try {
        if (hasHeaders) {
          ws = new Ctor(url, hasProtocols ? { headers, protocols } : { headers });
        } else if (hasProtocols) {
          ws = new Ctor(url, protocols);
        } else {
          ws = new Ctor(url);
        }
        ws.binaryType = 'arraybuffer';
      } catch (err) {
        emit(id, { type: 'error', message: err instanceof Error ? err.message : String(err) });
        emit(id, { type: 'close', code: 1006, reason: '' });
        return;
      }

      const entry: SocketEntry = {
        ws,
        emittedClose: false,
        pendingAsync: 0,
        chain: Promise.resolve(),
      };
      sockets.set(id, entry);

      ws.addEventListener('open', () => {
        if (sockets.get(id) !== entry) return;
        emit(id, { type: 'open' });
      });

      ws.addEventListener('message', (event: MessageEvent) => {
        if (entry.emittedClose) return;
        const sync = entry.pendingAsync === 0 ? decodeSocketDataSync(event.data, decoder) : null;
        if (sync !== null) {
          emit(id, { type: 'message', data: sync });
          return;
        }
        entry.pendingAsync += 1;
        entry.chain = entry.chain
          .then(async () => {
            if (entry.emittedClose) return;
            const text = await decodeSocketData(event.data, decoder);
            emit(id, { type: 'message', data: text });
          })
          .catch((err) => {
            emit(id, { type: 'error', message: err instanceof Error ? err.message : String(err) });
          })
          .finally(() => {
            entry.pendingAsync -= 1;
          });
      });

      ws.addEventListener('error', (event: Event) => {
        if (entry.emittedClose) return;
        emit(id, { type: 'error', message: formatWsError(event) });
      });

      ws.addEventListener('close', (event: CloseEvent) => {
        const code = typeof event.code === 'number' ? event.code : 1005;
        const reason = typeof event.reason === 'string' ? event.reason : '';
        const finalize = () => {
          if (sockets.get(id) === entry) {
            sockets.delete(id);
          }
          if (!entry.emittedClose) {
            entry.emittedClose = true;
            emit(id, { type: 'close', code, reason });
          }
        };
        if (entry.pendingAsync > 0) {
          entry.chain = entry.chain.then(finalize);
        } else {
          finalize();
        }
      });
    },

    sendText(id, text) {
      const entry = sockets.get(id);
      if (!entry || entry.ws.readyState !== WS_OPEN) return;
      entry.ws.send(text);
    },

    sendBinary(id, data) {
      const entry = sockets.get(id);
      if (!entry || entry.ws.readyState !== WS_OPEN) return;
      entry.ws.send(toArrayBufferView(data));
    },

    close(id, code) {
      const entry = sockets.get(id);
      if (!entry) return;
      sockets.delete(id);
      closeWebSocket(entry.ws, code);
    },

    closeAll() {
      const entries = [...sockets.values()];
      sockets.clear();
      for (const entry of entries) {
        closeWebSocket(entry.ws, 1000);
      }
    },
  };
}
