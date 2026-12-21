import type { TourneyInfo } from '@mb/shared';
import type { Game } from './game';
import type { Player } from './entities';

export interface TourneyOptions {
  interval: number; // seconds between the end of one tournament and the next signup
  signup: number; // signup window in seconds
  minPlayers: number;
  prize: number;
}

interface Bout { a: string; b: string | null; winner: string | null; started: boolean } // char ids

const NAMES = ['Spring Clash', 'Ember Cup', "Warden's Trial", 'Moonlit Melee', 'Wyrmfire Open', 'Grove Gauntlet'];

export class TourneyManager {
  state: TourneyInfo['state'] = 'idle';
  name = NAMES[0];
  entrants: string[] = [];
  rounds: Bout[][] = [];
  champion: string | undefined;
  timer: number;
  private count = 0;

  constructor(private game: Game, public opts: TourneyOptions) {
    this.timer = opts.interval;
  }

  info(p?: Player): TourneyInfo {
    const nm = (id: string | null) => (id ? this.game.charName(id) : null);
    return {
      state: this.state,
      name: this.name,
      startsIn: this.state === 'signup' ? Math.ceil(this.timer) : undefined,
      nextIn: this.state === 'idle' || this.state === 'finished' ? Math.ceil(this.timer) : undefined,
      entrants: this.entrants.map(id => this.game.charName(id)),
      rounds: this.rounds.map(r => r.map(b => ({ a: nm(b.a)!, b: nm(b.b), winner: nm(b.winner) }))),
      champion: this.champion ? this.game.charName(this.champion) : undefined,
      joined: !!p && this.entrants.includes(p.char.id),
    };
  }

  pushAll() { for (const p of this.game.online.values()) p.session.send({ t: 'tourney', info: this.info(p) }); }

  /** Opens signups immediately (admin / tests). */
  openSignup() {
    this.state = 'signup';
    this.name = `${NAMES[this.count++ % NAMES.length]} #${this.count}`;
    this.entrants = [];
    this.rounds = [];
    this.champion = undefined;
    this.timer = this.opts.signup;
    this.game.broadcastSystem(`Tournament "${this.name}" signups are open for ${this.opts.signup}s! Open the PvP panel (K) to join.`);
    this.pushAll();
  }

  join(p: Player) {
    if (this.state !== 'signup') return p.session.err('Tournament signups are not open right now.');
    if (this.entrants.includes(p.char.id)) return p.session.err('You are already signed up.');
    this.entrants.push(p.char.id);
    p.session.sys(`You joined ${this.name}.`);
    this.pushAll();
  }

  leave(p: Player) {
    if (this.state !== 'signup') return p.session.err('You can only withdraw during signups.');
    this.entrants = this.entrants.filter(e => e !== p.char.id);
    this.pushAll();
  }

  tick(dt: number) {
    this.timer -= dt;
    if ((this.state === 'idle' || this.state === 'finished') && this.timer <= 0) { this.openSignup(); return; }
    if (this.state === 'signup' && this.timer <= 0) {
      const present = this.entrants.filter(id => this.game.online.has(id));
      if (present.length < this.opts.minPlayers) {
        this.game.broadcastSystem(`${this.name} was cancelled: not enough contenders.`);
        this.state = 'idle';
        this.timer = this.opts.interval;
        this.entrants = [];
        this.pushAll();
        return;
      }
      this.entrants = present;
      this.state = 'running';
      // Seed randomly into a single-elimination bracket.
      const seeded = [...present].sort(() => Math.random() - 0.5);
      this.rounds = [this.pair(seeded)];
      this.game.broadcastSystem(`${this.name} begins with ${present.length} contenders!`);
      this.pushAll();
    }
    if (this.state === 'running') this.advance();
  }

  private pair(ids: string[]): Bout[] {
    const out: Bout[] = [];
    for (let i = 0; i < ids.length; i += 2) {
      const b = ids[i + 1] ?? null;
      out.push({ a: ids[i], b, winner: b === null ? ids[i] : null, started: b === null });
    }
    return out;
  }

  private advance() {
    const round = this.rounds[this.rounds.length - 1];
    let changed = false;
    for (const bout of round) {
      if (bout.winner || bout.started) continue;
      const pa = this.game.online.get(bout.a), pb = this.game.online.get(bout.b!);
      if (!pa || !pb) { bout.winner = pa ? bout.a : pb ? bout.b : bout.a; bout.started = true; changed = true; continue; }
      if (this.game.arena.inMatch(pa) || this.game.arena.inMatch(pb)) continue; // wait until both are free
      bout.started = true;
      changed = true;
      pa.session.sys(`Tournament match: you vs ${pb.name}!`);
      pb.session.sys(`Tournament match: you vs ${pa.name}!`);
      this.game.arena.start([pa], [pb], {
        ranked: false, tourney: true,
        onEnd: (w) => {
          bout.winner = w === 1 ? bout.b : bout.a; // draws favour the higher seed
          this.game.broadcastSystem(`[${this.name}] ${this.game.charName(bout.winner!)} advances.`);
          this.pushAll();
        },
      });
    }
    if (round.every(b => b.winner)) {
      const winners = round.map(b => b.winner!);
      if (winners.length === 1) this.finish(winners[0]);
      else { this.rounds.push(this.pair(winners)); changed = true; }
    }
    if (changed) this.pushAll();
  }

  private finish(championId: string) {
    this.state = 'finished';
    this.champion = championId;
    this.timer = this.opts.interval;
    const c = this.game.store.char(championId);
    if (c) {
      c.gold += this.opts.prize;
      c.honor += 100;
      if (!c.titles.includes('Champion')) c.titles.push('Champion');
      this.game.store.saveChar(c);
      const pl = this.game.online.get(championId);
      if (pl) { this.game.sendChar(pl); pl.session.toast(`You won ${this.name}! +${this.opts.prize} gold`, 'good'); }
    }
    this.game.broadcastSystem(`${this.game.charName(championId)} is the champion of ${this.name}!`);
    this.pushAll();
  }
}
