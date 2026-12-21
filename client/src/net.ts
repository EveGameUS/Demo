import type { C2S, S2C } from '@mb/shared';

type Handler = (m: S2C) => void;

export function defaultServerUrl(): string {
  const saved = localStorage.getItem('mb.server');
  if (saved) return saved;
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  }
  return 'ws://localhost:8080/ws'; // native wrappers (file://, capacitor://, tauri://)
}

export class Net {
  ws: WebSocket | null = null;
  private handlers: Handler[] = [];
  onClose: (() => void) | null = null;
  ping = 0;
  private pingTimer = 0;

  connect(url: string): Promise<void> {
    this.close();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        resolve();
        this.pingTimer = window.setInterval(() => this.send({ t: 'ping', ts: performance.now() }), 3000);
      };
      ws.onerror = () => { if (!opened) reject(new Error('Could not reach the server.')); };
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        if (this.ws === ws) { this.ws = null; if (opened) this.onClose?.(); }
      };
      ws.onmessage = ev => {
        const m = JSON.parse(ev.data) as S2C;
        if (m.t === 'pong') this.ping = Math.round(performance.now() - m.ts);
        for (const h of this.handlers) h(m);
      };
    });
  }

  on(h: Handler) { this.handlers.push(h); }
  send(m: C2S) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  close() { if (this.ws) { const w = this.ws; this.ws = null; w.close(); } clearInterval(this.pingTimer); }
}
