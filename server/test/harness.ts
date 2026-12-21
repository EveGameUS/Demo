import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import type { C2S, S2C } from '@mb/shared';
import { Game, type GameOptions } from '../src/game';
import { Store } from '../src/store';

export class World {
  game: Game;
  server: http.Server;
  wss: WebSocketServer;
  port = 0;
  constructor(opts: GameOptions = {}, store = new Store(null)) {
    this.game = new Game(store, { log: (m) => { if (m.includes('[error]')) console.error(m); }, snapEvery: 1, ...opts });
    this.server = http.createServer();
    this.wss = new WebSocketServer({ server: this.server, path: '/ws' });
    this.wss.on('connection', ws => this.game.connect(ws));
  }
  async listen() {
    await new Promise<void>(r => this.server.listen(0, r));
    this.port = (this.server.address() as AddressInfo).port;
  }
  async close() {
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>(r => this.wss.close(() => r()));
    await new Promise<void>(r => this.server.close(() => r()));
  }
  /** Advance the simulation and let network I/O flow. */
  async step(n = 1) {
    for (let i = 0; i < n; i++) { this.game.step(1 / 20); if (i % 5 === 4) await flush(); }
    await flush();
  }
  async until(pred: () => boolean, maxSteps = 400, label = 'condition') {
    for (let i = 0; i < maxSteps; i++) {
      if (pred()) return;
      await this.step(1);
    }
    if (!pred()) throw new Error(`Timed out waiting for ${label}`);
  }
  player(name: string) {
    const p = this.game.findOnline(name);
    if (!p) throw new Error(`${name} not online`);
    return p;
  }
}

export const flush = () => new Promise<void>(r => setTimeout(r, 2));

export class Bot {
  ws!: WebSocket;
  msgs: S2C[] = [];
  constructor(public world: World) {}
  async connect() {
    this.ws = new WebSocket(`ws://127.0.0.1:${this.world.port}/ws`);
    this.ws.on('message', d => this.msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((res, rej) => { this.ws.once('open', () => res()); this.ws.once('error', rej); });
    await this.world.until(() => this.msgs.some(m => m.t === 'welcome'), 200, 'welcome');
    return this;
  }
  private mark = 0;
  send(m: C2S) { this.mark = this.msgs.length; this.ws.send(JSON.stringify(m)); }
  last<T extends S2C['t']>(t: T): Extract<S2C, { t: T }> | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === t) return this.msgs[i] as Extract<S2C, { t: T }>;
    return undefined;
  }
  all<T extends S2C['t']>(t: T): Extract<S2C, { t: T }>[] { return this.msgs.filter(m => m.t === t) as Extract<S2C, { t: T }>[]; }
  async next<T extends S2C['t']>(t: T, pred: (m: Extract<S2C, { t: T }>) => boolean = () => true, maxSteps = 200): Promise<Extract<S2C, { t: T }>> {
    // search from the last command we sent, so replies that already arrived are not missed
    const start = Math.min(this.mark, this.msgs.length);
    let found: Extract<S2C, { t: T }> | undefined;
    const check = () => {
      for (let i = start; i < this.msgs.length; i++) {
        const m = this.msgs[i];
        if (m.t === t && pred(m as Extract<S2C, { t: T }>)) { found = m as Extract<S2C, { t: T }>; return true; }
      }
      return false;
    };
    // the message may already have arrived before we were asked
    for (let i = 0; i < 50 && !check(); i++) await flush();
    if (!found) await this.world.until(check, maxSteps, `message ${t}`);
    return found!;
  }
  /** Register, create a character of the given class, and enter the world. */
  async join(name: string, cls: 'arcanist' | 'beastcaller' | 'vanguard' | 'shadowstalker' = 'vanguard') {
    await this.connect();
    this.send({ t: 'register', user: name.toLowerCase(), pass: 'secret123' });
    await this.next('auth');
    this.send({ t: 'createChar', name, cls });
    const chars = await this.next('chars');
    this.send({ t: 'selectChar', id: chars.chars[0].id });
    await this.next('enter');
    return this;
  }
  close() { this.ws.close(); }
}
