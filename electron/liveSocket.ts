import WebSocket from 'ws';

export type LiveSocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: string }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string };

export function createLiveSocketManager(
  emit: (id: string, event: LiveSocketEvent) => void,
): {
  open(id: string, url: string, headers?: Record<string, string>, protocols?: string[]): void;
  sendText(id: string, text: string): void;
  sendBinary(id: string, data: Uint8Array): void;
  close(id: string, code?: number, discardPending?: boolean): void;
  closeAll(): void;
} {
  const sockets = new Map<string, WebSocket>();

  function send(id: string, data: string | Uint8Array): void {
    const socket = sockets.get(id);
    if (socket?.readyState === WebSocket.OPEN) socket.send(data);
  }

  return {
    open(id, url, headers, protocols) {
      const existing = sockets.get(id);
      if (existing) {
        sockets.delete(id);
        existing.close(1000);
      }

      let socket: WebSocket;
      try {
        const protocol = new URL(url).protocol;
        if (!['ws:', 'wss:', 'http:', 'https:'].includes(protocol)) {
          throw new Error('Unsupported WebSocket URL protocol');
        }
        socket = new WebSocket(url, protocols ?? [], { headers, perMessageDeflate: false });
      } catch (err) {
        emit(id, { type: 'error', message: err instanceof Error ? err.message : String(err) });
        emit(id, { type: 'close', code: 1006, reason: '' });
        return;
      }
      sockets.set(id, socket);

      const emitCurrent = (event: LiveSocketEvent) => {
        if (sockets.get(id) === socket) emit(id, event);
      };

      socket.on('open', () => emitCurrent({ type: 'open' }));
      socket.on('message', (data) => {
        const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
        emitCurrent({ type: 'message', data: bytes.toString('utf8') });
      });
      socket.on('error', (err) => emitCurrent({ type: 'error', message: err.message }));
      socket.on('close', (code, reason) => {
        if (sockets.get(id) !== socket) return;
        sockets.delete(id);
        emit(id, { type: 'close', code, reason: reason.toString('utf8') });
      });
    },

    sendText: send,
    sendBinary: send,

    close(id, code, discardPending) {
      const socket = sockets.get(id);
      if (discardPending) socket?.terminate();
      else socket?.close(code);
    },

    closeAll() {
      for (const socket of sockets.values()) socket.terminate();
    },
  };
}
