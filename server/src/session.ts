import type { WebSocket } from 'ws';
import type { S2C } from '@mb/shared';
import type { Player } from './entities';

export class Session {
  accountId: string | null = null;
  user = '';
  player: Player | null = null;
  guildTag: string | undefined;
  partyInvite: { from: string; partyId: string; at: number } | null = null;
  guildInvite: { from: string; guildId: string; at: number } | null = null;
  // simple token-bucket rate limiting
  private tokens = 60;
  private lastRefill = Date.now();
  closed = false;

  constructor(public ws: WebSocket) {}

  send(msg: S2C) {
    if (this.closed || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(msg));
  }
  err(msg: string) { this.send({ t: 'err', msg }); }
  toast(text: string, kind: 'info' | 'good' | 'bad' | 'loot' = 'info') { this.send({ t: 'toast', text, kind }); }
  sys(text: string) { this.send({ t: 'chat', ch: 'system', from: '', text }); }

  allow(): boolean {
    const now = Date.now();
    this.tokens = Math.min(60, this.tokens + ((now - this.lastRefill) / 1000) * 40);
    this.lastRefill = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
