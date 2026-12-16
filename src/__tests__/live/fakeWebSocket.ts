type Listener = (event: unknown) => void;

export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  static reset(): void {
    FakeWebSocket.instances = [];
  }

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  protocol = '';
  extensions = '';
  bufferedAmount = 0;
  binaryType: 'blob' | 'arraybuffer' = 'blob';
  readyState = FakeWebSocket.CONNECTING;

  readonly sent: Array<string | Uint8Array | Blob | ArrayBuffer> = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  private listeners = new Map<string, Set<Listener>>();

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    if (Array.isArray(protocols) && protocols.length > 0) {
      this.protocol = protocols[0];
    } else if (typeof protocols === 'string') {
      this.protocol = protocols;
    }
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: { type: string }): boolean {
    const prop = (this as unknown as Record<string, ((e: unknown) => void) | null>)[`on${event.type}`];
    if (typeof prop === 'function') prop(event);
    const set = this.listeners.get(event.type);
    if (set) {
      for (const fn of [...set]) fn(event);
    }
    return true;
  }

  send(data: string | Uint8Array | Blob | ArrayBuffer): void {
    this.sent.push(data);
  }

  open(): void {
    if (this.readyState !== FakeWebSocket.CONNECTING) return;
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent({ type: 'open' });
  }

  message(objOrBlob: unknown): void {
    let data: unknown;
    if (
      typeof objOrBlob === 'string' ||
      objOrBlob instanceof Blob ||
      objOrBlob instanceof ArrayBuffer ||
      ArrayBuffer.isView(objOrBlob)
    ) {
      data = objOrBlob;
    } else {
      data = JSON.stringify(objOrBlob);
    }
    this.dispatchEvent({ type: 'message', data } as { type: string; data: unknown });
  }

  error(message = 'WebSocket error'): void {
    this.dispatchEvent({ type: 'error', message } as { type: string; message: string });
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.dispatchEvent({
      type: 'close',
      code: code ?? 1000,
      reason: reason ?? '',
      wasClean: (code ?? 1000) === 1000,
    } as { type: string; code: number; reason: string; wasClean: boolean });
  }
}
