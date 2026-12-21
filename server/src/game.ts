// Top-level game server: sessions, message routing, zones and instances.
import type { WebSocket } from 'ws';
import {
  CLASSES, CLASS_IDS, INVENTORY_SIZE, MAX_LEVEL, POTION_PRICE, PROTOCOL_VERSION, SLOTS, TICK_RATE, ZONES,
  canEquip, makePotion, mulberry32, newCharacter, rollLoot, validateName,
  type C2S, type CharSummary, type CharacterData, type Stat, type ZoneDef,
} from '@mb/shared';
import { Store, newId } from './store';
import { Session } from './session';
import { Player, type Monster, type Portal } from './entities';
import { Zone, type ZoneHost } from './zone';
import { PartyManager } from './party';
import { GuildManager } from './guild';
import { ArenaManager } from './arena';
import { TourneyManager, type TourneyOptions } from './tourney';

export interface GameOptions {
  tourney?: Partial<TourneyOptions>;
  snapEvery?: number; // ticks between snapshots
  log?: (msg: string) => void;
}

const MAX_CHARS = 4;
const INSTANCE_TTL = 60; // seconds an empty instance lingers

export class Game implements ZoneHost {
  sessions = new Set<Session>();
  online = new Map<string, Player>(); // charId -> player
  zones = new Map<string, Zone>();
  parties = new PartyManager(this);
  guilds = new GuildManager(this);
  arena = new ArenaManager(this);
  tourney: TourneyManager;
  tickNo = 0;
  private timer: NodeJS.Timeout | null = null;
  private rng = mulberry32(Date.now() & 0x7fffffff);
  private log: (m: string) => void;
  private raidCounter = 0;
  private snapEvery: number;

  constructor(public store: Store, opts: GameOptions = {}) {
    this.log = opts.log ?? (m => console.log(m));
    this.snapEvery = opts.snapEvery ?? 2;
    this.tourney = new TourneyManager(this, { interval: 600, signup: 90, minPlayers: 2, prize: 300, ...opts.tourney });
    for (const def of Object.values(ZONES)) {
      if (!def.instanced) this.zones.set(def.id, new Zone(def.id, def, this));
    }
  }

  start() {
    const dt = 1 / TICK_RATE;
    let last = performance.now();
    let acc = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += Math.min(0.25, (now - last) / 1000);
      last = now;
      while (acc >= dt) { this.step(dt); acc -= dt; }
    }, 1000 / TICK_RATE);
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  step(dt: number) {
    this.tickNo++;
    for (const z of this.zones.values()) z.tick(dt);
    this.arena.tick(dt);
    this.tourney.tick(dt);
    if (this.tickNo % this.snapEvery === 0) for (const z of this.zones.values()) if (z.players.size) z.broadcast(this.tickNo);
    if (this.tickNo % TICK_RATE === 0) {
      this.parties.pushAll();
      for (const z of [...this.zones.values()]) {
        if (z.def.instanced && !z.arena && z.players.size === 0 && z.time - z.emptySince > INSTANCE_TTL) this.destroyInstance(z);
      }
    }
    if (this.tickNo % (TICK_RATE * 30) === 0) this.store.touch();
  }

  // ------------------------------------------------------------------ helpers
  charName(id: string) { return this.online.get(id)?.name ?? this.store.char(id)?.name ?? '?'; }
  findOnline(name: string): Player | undefined {
    const n = (name ?? '').toLowerCase();
    for (const p of this.online.values()) if (p.name.toLowerCase() === n) return p;
    return undefined;
  }
  sendChar(p: Player) { p.session.send({ t: 'char', char: p.char, stats: p.stats }); }
  broadcastSystem(text: string) { for (const p of this.online.values()) p.session.sys(text); }
  private summaries(accountId: string): CharSummary[] {
    const acc = this.store.account(accountId);
    return (acc?.chars ?? []).map(id => this.store.char(id)).filter((c): c is CharacterData => !!c)
      .map(c => ({ id: c.id, name: c.name, cls: c.cls, level: c.level }));
  }

  createInstance(id: string, def: ZoneDef): Zone {
    const z = new Zone(id, def, this);
    this.zones.set(id, z);
    return z;
  }
  destroyInstance(z: Zone) {
    for (const p of [...z.players]) this.transfer(p, this.zones.get('town')!, ZONES.town.spawn.x, ZONES.town.spawn.z);
    this.zones.delete(z.id);
  }

  // ------------------------------------------------------------------ ZoneHost
  sameParty(a: Player, b: Player) { return this.parties.same(a, b); }
  partyMembersInZone(p: Player) { return this.parties.onlineMembers(p).filter(m => m.zone === p.zone); }
  onCharChanged(p: Player) { this.sendChar(p); }
  onLevelUp(p: Player) {
    p.session.toast(`Level up! You are now level ${p.char.level}.`, 'good');
    if (p.char.level === MAX_LEVEL) this.broadcastSystem(`${p.name} has reached the maximum level!`);
    const g = this.guilds.of(p);
    if (g) this.guilds.push(g);
  }
  onPortal(p: Player, portal: Portal) {
    const def = ZONES[portal.to];
    if (!def) return;
    if (p.char.level < def.minLevel) { p.session.toast(`${def.name} requires level ${def.minLevel}.`, 'bad'); p.x -= Math.sign(portal.x - p.x) * 2; p.z -= Math.sign(portal.z - p.z) * 2; return; }
    const target = this.zones.get(portal.to);
    if (target) this.transfer(p, target, portal.tx, portal.tz);
  }
  onPlayerDeath(zone: Zone, victim: Player, killer: Player | null) {
    if (zone.arena) return; // arena manager decides outcomes
    if (killer && killer !== victim) {
      killer.char.pvpKills++;
      killer.char.honor += Math.max(2, 10 + (victim.level - killer.level) * 2);
      killer.session.toast(`You defeated ${victim.name}! (+honor)`, 'good');
      victim.session.toast(`You were slain by ${killer.name}.`, 'bad');
      this.sendChar(killer);
    } else {
      const lost = Math.floor(victim.char.gold * 0.05);
      victim.char.gold -= lost;
      victim.session.toast(lost ? `You died and dropped ${lost} gold.` : 'You died.', 'bad');
      this.sendChar(victim);
    }
  }
  onBossKilled(zone: Zone, boss: Monster) {
    const names: string[] = [];
    for (const p of zone.players) {
      names.push(p.name);
      p.char.raidClears++;
      if (!p.char.titles.includes('Wyrmslayer')) p.char.titles.push('Wyrmslayer');
      for (let i = 0; i < 2; i++) {
        const item = rollLoot(boss.level, zone.rng, { boss: true, cls: p.char.cls });
        if (item) zone.dropLoot(boss.x + (zone.rng() - 0.5) * 5, boss.z + (zone.rng() - 0.5) * 5, item, new Set([p.id]));
      }
      p.session.toast(`${boss.name} has fallen! Claim your spoils.`, 'good');
      this.sendChar(p);
    }
    this.broadcastSystem(`${names.join(', ')} defeated ${boss.name} in the Ember Sanctum!`);
  }

  // ------------------------------------------------------------------ world membership
  transfer(p: Player, zone: Zone, x: number, z: number) {
    const from = p.zone;
    if (from) from.removePlayer(p);
    p.zone = zone;
    zone.addPlayer(p, x, z);
    if (!zone.def.instanced) { p.char.zone = zone.id; p.char.x = p.x; p.char.z = p.z; }
    p.session.send({ t: 'enter', you: p.id, zone: zone.info(), char: p.char, stats: p.stats });
    const party = this.parties.of(p.char.id);
    if (party) this.parties.push(party);
  }

  private enterWorld(s: Session, char: CharacterData) {
    const existing = this.online.get(char.id);
    if (existing) this.leaveWorld(existing.session);
    // migrate inventory size if needed
    while (char.inventory.length < INVENTORY_SIZE) char.inventory.push(null);
    const p = new Player(s, char);
    s.player = p;
    this.online.set(char.id, p);
    const g = char.guildId ? this.store.guild(char.guildId) : undefined;
    if (char.guildId && !g) delete char.guildId;
    s.guildTag = g?.tag;
    const zone = this.zones.get(char.zone) ?? this.zones.get('town')!;
    const def = zone.def;
    const pos = zone.id === char.zone ? { x: char.x, z: char.z } : def.spawn;
    zone.applyStats(p);
    p.hp = p.mhp; p.mp = p.mmp;
    this.transfer(p, zone, pos.x, pos.z);
    s.send({ t: 'guild', guild: g ? this.guilds.info(g) : null });
    if (g) { this.guilds.push(g); s.send({ t: 'chat', ch: 'guild', from: '', text: `Guild MOTD: ${g.motd}` }); }
    this.arena.push(p);
    s.send({ t: 'tourney', info: this.tourney.info(p) });
    s.sys(`Welcome to Magic & Beast, ${p.name}! Press H for help.`);
    this.log(`[world] ${char.name} entered ${zone.id} (${this.online.size} online)`);
  }

  leaveWorld(s: Session) {
    const p = s.player;
    if (!p) return;
    this.arena.onLogout(p);
    this.parties.leave(p);
    const zone = p.zone;
    if (zone) {
      if (!zone.def.instanced) { p.char.zone = zone.id; p.char.x = p.x; p.char.z = p.z; }
      else { p.char.zone = 'town'; p.char.x = ZONES.town.spawn.x; p.char.z = ZONES.town.spawn.z; }
      zone.removePlayer(p);
    }
    p.zone = null;
    this.online.delete(p.char.id);
    s.player = null;
    this.store.saveChar(p.char);
    const g = this.guilds.of(p);
    if (g) this.guilds.push(g);
    this.log(`[world] ${p.name} left (${this.online.size} online)`);
  }

  // ------------------------------------------------------------------ connections
  connect(ws: WebSocket): Session {
    const s = new Session(ws);
    this.sessions.add(s);
    s.send({ t: 'welcome', v: PROTOCOL_VERSION });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const raw = data.toString();
      if (raw.length > 4096) return;
      if (!s.allow()) return;
      let msg: C2S;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof (msg as { t?: unknown }).t !== 'string') return;
      this.handle(s, msg).catch(err => { this.log(`[error] ${err?.stack ?? err}`); s.err('Server error.'); });
    });
    ws.on('close', () => this.disconnect(s));
    ws.on('error', () => this.disconnect(s));
    return s;
  }

  disconnect(s: Session) {
    if (s.closed) return;
    s.closed = true;
    this.leaveWorld(s);
    this.sessions.delete(s);
  }

  async handle(s: Session, m: C2S): Promise<void> {
    switch (m.t) {
      case 'hello': return;
      case 'ping': s.send({ t: 'pong', ts: m.ts }); return;
      case 'register': {
        const user = String(m.user ?? '').trim();
        const pass = String(m.pass ?? '');
        if (!/^[A-Za-z0-9_]{3,16}$/.test(user)) return s.err('Usernames must be 3-16 letters, digits or _.');
        if (pass.length < 6 || pass.length > 128) return s.err('Passwords must be at least 6 characters.');
        if (this.store.findAccountByUser(user)) return s.err('That username is taken.');
        const acc = await this.store.createAccount(user, pass);
        this.login(s, acc.id, acc.user);
        return;
      }
      case 'login': {
        const acc = this.store.findAccountByUser(String(m.user ?? ''));
        if (!acc || !(await this.store.verify(acc, String(m.pass ?? '')))) return s.err('Invalid username or password.');
        this.login(s, acc.id, acc.user);
        return;
      }
    }
    if (!s.accountId) return s.err('Please log in.');
    const accountId = s.accountId;

    switch (m.t) {
      case 'createChar': {
        const acc = this.store.account(accountId)!;
        if (acc.chars.length >= MAX_CHARS) return s.err(`You can have at most ${MAX_CHARS} characters.`);
        const err = validateName(String(m.name ?? ''));
        if (err) return s.err(err);
        if (!CLASS_IDS.includes(m.cls)) return s.err('Unknown class.');
        if (this.store.charByName(m.name)) return s.err('That name is taken.');
        const c = newCharacter(newId(), accountId, m.name, m.cls, this.rng);
        acc.chars.push(c.id);
        this.store.saveChar(c);
        s.send({ t: 'chars', chars: this.summaries(accountId) });
        return;
      }
      case 'deleteChar': {
        const c = this.store.char(m.id);
        if (!c || c.accountId !== accountId) return s.err('No such character.');
        if (this.online.has(c.id)) return s.err('That character is online.');
        const g = c.guildId ? this.store.guild(c.guildId) : undefined;
        if (g) this.guilds.removeMember(g, c.id);
        this.store.deleteChar(c.id);
        s.send({ t: 'chars', chars: this.summaries(accountId) });
        return;
      }
      case 'selectChar': {
        const c = this.store.char(m.id);
        if (!c || c.accountId !== accountId) return s.err('No such character.');
        if (s.player) this.leaveWorld(s);
        this.enterWorld(s, c);
        return;
      }
      case 'logoutChar':
        this.leaveWorld(s);
        s.send({ t: 'chars', chars: this.summaries(accountId) });
        return;
    }

    const p = s.player;
    if (!p || !p.zone) return;
    const zone = p.zone;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

    switch (m.t) {
      case 'move': {
        const x = num(m.x), z = num(m.z);
        if (Number.isNaN(x) || Number.isNaN(z)) return;
        p.dest = { x, z }; p.dir = null; p.targetId = null; p.pickupId = null;
        return;
      }
      case 'moveDir': {
        const dx = num(m.dx), dz = num(m.dz);
        if (Number.isNaN(dx) || Number.isNaN(dz)) return;
        const l = Math.hypot(dx, dz);
        p.dir = l > 0.01 ? { x: dx / l, z: dz / l } : null;
        p.dest = null; p.pickupId = null;
        if (p.dir) p.targetId = null;
        return;
      }
      case 'stop': p.dir = null; p.dest = null; return;
      case 'attack': {
        const t = zone.unit(m.id);
        if (!t || !zone.hostile(p, t)) return;
        p.targetId = t.id; p.dest = null; p.dir = null; p.pickupId = null;
        return;
      }
      case 'cast': {
        const err = zone.castSkill(p, Math.floor(num(m.slot)), num(m.x), num(m.z), typeof m.id === 'number' ? m.id : undefined);
        if (err) s.toast(err, 'bad');
        return;
      }
      case 'potion': { const err = zone.usePotion(p); if (err) s.toast(err, 'bad'); return; }
      case 'pickup': p.pickupId = m.id; p.targetId = null; p.dest = null; p.dir = null; return;
      case 'respawn': return this.respawn(p);
      case 'equip': return this.equip(p, m.idx);
      case 'unequip': return this.unequip(p, m.slot);
      case 'sell': return this.sell(p, m.idx);
      case 'buy': return this.buy(p);
      case 'alloc': {
        const stat = m.stat as Stat;
        if (!['str', 'int', 'agi', 'vit'].includes(stat) || p.char.unspent <= 0) return;
        p.char.unspent--;
        p.char.stats[stat]++;
        zone.applyStats(p);
        this.sendChar(p);
        return;
      }
      case 'chat': return this.chat(p, m.ch, String(m.text ?? ''), m.to);
      case 'party':
        switch (m.op) {
          case 'invite': return this.parties.invite(p, m.name ?? '');
          case 'accept': return this.parties.accept(p);
          case 'decline': return this.parties.decline(p);
          case 'leave': return this.parties.leave(p);
          case 'kick': return this.parties.kick(p, m.name ?? '');
          case 'promote': return this.parties.promote(p, m.name ?? '');
        }
        return;
      case 'guild':
        switch (m.op) {
          case 'create': return this.guilds.create(p, m.name ?? '', m.tag ?? '');
          case 'invite': return this.guilds.invite(p, m.name ?? '');
          case 'accept': return this.guilds.accept(p);
          case 'decline': return this.guilds.decline(p);
          case 'leave': return this.guilds.leave(p);
          case 'kick': return this.guilds.kick(p, m.name ?? '');
          case 'promote': return this.guilds.promote(p, m.name ?? '');
          case 'demote': return this.guilds.demote(p, m.name ?? '');
          case 'motd': return this.guilds.motd(p, m.text ?? '');
          case 'info': { const g = this.guilds.of(p); s.send({ t: 'guild', guild: g ? this.guilds.info(g) : null }); return; }
        }
        return;
      case 'arena':
        if (m.op === 'queue') return this.arena.queue(p, m.mode ?? '1v1');
        if (m.op === 'leave') return this.arena.leave(p);
        return this.arena.push(p);
      case 'tourney':
        if (m.op === 'join') return this.tourney.join(p);
        if (m.op === 'leave') return this.tourney.leave(p);
        s.send({ t: 'tourney', info: this.tourney.info(p) });
        return;
      case 'raid': return this.enterRaid(p);
    }
  }

  private login(s: Session, accountId: string, user: string) {
    // Kick any other session on the same account.
    for (const other of this.sessions) {
      if (other !== s && other.accountId === accountId) {
        other.err('Logged in from another location.');
        this.leaveWorld(other);
        other.accountId = null;
        other.ws.close();
      }
    }
    if (s.player) this.leaveWorld(s);
    s.accountId = accountId;
    s.user = user;
    s.send({ t: 'auth', user, chars: this.summaries(accountId) });
  }

  // ------------------------------------------------------------------ actions
  private respawn(p: Player) {
    if (!p.dead || !p.zone || p.zone.arena) return;
    p.dead = false;
    p.hp = p.mhp; p.mp = p.mmp; p.buffs = [];
    if (p.zone.def.instanced) {
      p.x = p.zone.def.spawn.x; p.z = p.zone.def.spawn.z;
      this.transfer(p, p.zone, p.x, p.z);
    } else {
      const town = this.zones.get('town')!;
      this.transfer(p, town, ZONES.town.spawn.x, ZONES.town.spawn.z);
    }
  }

  private equip(p: Player, idx: number) {
    const inv = p.char.inventory;
    const item = inv[idx];
    if (!item) return;
    const err = canEquip(p.char, item);
    if (err) return p.session.toast(err, 'bad');
    const slot = item.slot as (typeof SLOTS)[number];
    inv[idx] = p.char.equipment[slot] ?? null;
    p.char.equipment[slot] = item;
    p.zone!.applyStats(p);
    this.sendChar(p);
  }

  private unequip(p: Player, slot: string) {
    if (!SLOTS.includes(slot as (typeof SLOTS)[number])) return;
    const s = slot as (typeof SLOTS)[number];
    const item = p.char.equipment[s];
    if (!item) return;
    const idx = p.char.inventory.findIndex(i => i === null);
    if (idx < 0) return p.session.toast('Inventory full.', 'bad');
    p.char.inventory[idx] = item;
    delete p.char.equipment[s];
    p.zone!.applyStats(p);
    this.sendChar(p);
  }

  private sell(p: Player, idx: number) {
    if (p.zone?.def.id !== 'town') return p.session.toast('Visit the Merchant in town to sell.', 'bad');
    const item = p.char.inventory[idx];
    if (!item) return;
    const value = item.value * (item.qty ?? 1);
    p.char.gold += value;
    p.char.inventory[idx] = null;
    p.session.toast(`Sold ${item.name} for ${value} gold.`, 'info');
    this.sendChar(p);
  }

  private buy(p: Player) {
    if (p.zone?.def.id !== 'town') return p.session.toast('Visit the Merchant in town to buy.', 'bad');
    if (p.char.gold < POTION_PRICE) return p.session.toast('Not enough gold.', 'bad');
    const stack = p.char.inventory.find(i => i?.slot === 'potion');
    if (stack) stack.qty = (stack.qty ?? 1) + 1;
    else {
      const idx = p.char.inventory.findIndex(i => i === null);
      if (idx < 0) return p.session.toast('Inventory full.', 'bad');
      p.char.inventory[idx] = makePotion(1);
    }
    p.char.gold -= POTION_PRICE;
    this.sendChar(p);
  }

  private chat(p: Player, ch: string, text: string, to?: string) {
    text = text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
    if (!text) return;
    const msg = { t: 'chat' as const, ch: ch as 'say', from: p.name, text };
    switch (ch) {
      case 'say': for (const o of p.zone!.players) o.session.send(msg); return;
      case 'world': for (const o of this.online.values()) o.session.send(msg); return;
      case 'party': {
        if (!this.parties.of(p.char.id)) return p.session.err('You are not in a party.');
        for (const o of this.parties.onlineMembers(p)) o.session.send(msg);
        return;
      }
      case 'guild': {
        const g = this.guilds.of(p);
        if (!g) return p.session.err('You are not in a guild.');
        for (const id of g.members) this.online.get(id)?.session.send(msg);
        return;
      }
      case 'whisper': {
        const target = this.findOnline(to ?? '');
        if (!target) return p.session.err(`${to} is not online.`);
        target.session.send({ t: 'chat', ch: 'whisper', from: p.name, text, to: target.name });
        if (target !== p) p.session.send({ t: 'chat', ch: 'whisper', from: p.name, text, to: target.name });
        return;
      }
    }
  }

  private enterRaid(p: Player) {
    const def = ZONES.raid;
    if (p.char.level < def.minLevel) return p.session.err(`The Ember Sanctum requires level ${def.minLevel}.`);
    if (this.arena.inMatch(p)) return p.session.err('You are in an arena match.');
    if (p.zone?.def.id === 'raid') return p.session.err('You are already in the raid.');
    if (p.zone?.def.id !== 'town') return p.session.err('Speak to the Gatewarden in town to enter the raid.');
    if (p.dead) return p.session.err('You are dead.');
    // Join the party's existing instance, or open a new one.
    const party = this.parties.of(p.char.id);
    const key = party ? `raid:${party.id}` : `raid:solo:${p.char.id}`;
    let zone = [...this.zones.values()].find(z => z.id.startsWith(key + ':'));
    if (!zone) {
      zone = this.createInstance(`${key}:${++this.raidCounter}`, def);
      zone.emptySince = zone.time;
      if (party) this.parties.notifyChat(party, `${p.name} opened the Ember Sanctum. Visit the Gatewarden to join.`);
    }
    this.transfer(p, zone, def.spawn.x, def.spawn.z);
  }
}

// Utility for tests / admin
export function classNames() { return CLASS_IDS.map(c => CLASSES[c].name); }
