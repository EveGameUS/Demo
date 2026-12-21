import { ARENA_STARTS, ZONES, eloDelta, type ArenaInfo, type ArenaMode, type CharacterData } from '@mb/shared';
import type { Game } from './game';
import type { Player } from './entities';
import type { Zone } from './zone';

const COUNTDOWN = 5;
const MATCH_TIME = 180;
const RETURN_DELAY = 4;

interface ReturnPoint { zone: string; x: number; z: number }

export interface Match {
  id: number;
  zone: Zone;
  teams: [CharacterData[], CharacterData[]];
  ranked: boolean;
  tourney: boolean;
  state: 'countdown' | 'fight' | 'end';
  t: number;
  winner: 0 | 1 | -1 | null;
  returns: Map<string, ReturnPoint>;
  onEnd?: (winner: 0 | 1 | -1, m: Match) => void;
}

export class ArenaManager {
  queues: Record<ArenaMode, { p: Player; at: number }[]> = { '1v1': [], '2v2': [] };
  matches = new Map<number, Match>();
  byChar = new Map<string, Match>();
  private nextId = 1;

  constructor(private game: Game) {}

  queuedMode(p: Player): ArenaMode | null {
    for (const mode of ['1v1', '2v2'] as ArenaMode[]) if (this.queues[mode].some(q => q.p === p)) return mode;
    return null;
  }

  inMatch(p: Player | CharacterData) { return this.byChar.has('char' in p ? p.char.id : p.id); }

  info(p: Player): ArenaInfo {
    const mode = this.queuedMode(p);
    const q = mode ? this.queues[mode].find(x => x.p === p) : undefined;
    const ladder = this.game.store.allChars()
      .filter(c => c.arenaWins + c.arenaLosses > 0)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 10)
      .map(c => ({ name: c.name, rating: c.rating, wins: c.arenaWins, losses: c.arenaLosses }));
    return {
      state: this.inMatch(p) ? 'match' : mode ? 'queued' : 'idle',
      mode: mode ?? undefined,
      queuedFor: q ? Math.round((Date.now() - q.at) / 1000) : undefined,
      rating: p.char.rating, wins: p.char.arenaWins, losses: p.char.arenaLosses, ladder,
    };
  }

  push(p: Player) { p.session.send({ t: 'arena', info: this.info(p) }); }

  queue(p: Player, mode: ArenaMode) {
    if (mode !== '1v1' && mode !== '2v2') return p.session.err('Unknown arena mode.');
    if (this.inMatch(p)) return p.session.err('You are already in a match.');
    if (p.zone?.def.instanced) return p.session.err('Leave this instance before queueing.');
    if (p.dead) return p.session.err('You cannot queue while dead.');
    this.leave(p, true);
    this.queues[mode].push({ p, at: Date.now() });
    p.session.sys(`Queued for ${mode} arena.`);
    this.push(p);
  }

  leave(p: Player, silent = false) {
    let was = false;
    for (const mode of ['1v1', '2v2'] as ArenaMode[]) {
      const before = this.queues[mode].length;
      this.queues[mode] = this.queues[mode].filter(q => q.p !== p);
      was ||= before !== this.queues[mode].length;
    }
    if (was && !silent) { p.session.sys('Left the arena queue.'); this.push(p); }
  }

  /** Called when a player disconnects. */
  onLogout(p: Player) { this.leave(p, true); }

  private eligible(p: Player) {
    return this.game.online.get(p.char.id) === p && !p.dead && !this.inMatch(p) && !p.zone?.def.instanced;
  }

  tick(dt: number) {
    // Matchmaking
    for (const mode of ['1v1', '2v2'] as ArenaMode[]) {
      this.queues[mode] = this.queues[mode].filter(q => this.game.online.get(q.p.char.id) === q.p);
      const need = mode === '1v1' ? 2 : 4;
      const ready = this.queues[mode].filter(q => this.eligible(q.p));
      if (ready.length >= need) {
        const first = ready[0];
        // pick the closest-rated opponents for the longest-waiting player
        const rest = ready.slice(1).sort((a, b) => Math.abs(a.p.char.rating - first.p.char.rating) - Math.abs(b.p.char.rating - first.p.char.rating));
        const group = [first, ...rest.slice(0, need - 1)].map(q => q.p);
        for (const p of group) this.leave(p, true);
        if (mode === '1v1') this.start([group[0]], [group[1]], { ranked: true });
        else {
          group.sort((a, b) => b.char.rating - a.char.rating);
          this.start([group[0], group[3]], [group[1], group[2]], { ranked: true });
        }
      }
    }
    for (const m of [...this.matches.values()]) this.tickMatch(m, dt);
  }

  start(a: Player[], b: Player[], opts: { ranked: boolean; tourney?: boolean; onEnd?: Match['onEnd'] }): Match {
    const id = this.nextId++;
    const zone = this.game.createInstance(`arena:${id}`, ZONES.arena);
    zone.arena = true;
    const match: Match = {
      id, zone, teams: [a.map(p => p.char), b.map(p => p.char)], ranked: opts.ranked, tourney: !!opts.tourney,
      state: 'countdown', t: COUNTDOWN, winner: null, returns: new Map(), onEnd: opts.onEnd,
    };
    this.matches.set(id, match);
    [a, b].forEach((team, ti) => team.forEach((p, i) => {
      this.leave(p, true);
      this.byChar.set(p.char.id, match);
      const from = p.zone;
      match.returns.set(p.char.id, from && !from.def.instanced ? { zone: from.id, x: p.x, z: p.z } : { zone: 'town', x: ZONES.town.spawn.x, z: ZONES.town.spawn.z });
      const pos = ARENA_STARTS[ti][i % ARENA_STARTS[ti].length];
      if (p.dead) p.dead = false;
      this.game.transfer(p, zone, pos.x, pos.z);
      p.team = ti + 1;
      p.hp = p.mhp; p.mp = p.mmp; p.cds = [0, 0, 0, 0]; p.potCd = 0; p.buffs = [];
      p.frozen = true;
      p.session.send({ t: 'match', state: 'countdown', secs: COUNTDOWN, tourney: match.tourney });
      this.push(p);
    }));
    return match;
  }

  private players(m: Match, team: 0 | 1): Player[] {
    return m.teams[team].map(c => this.game.online.get(c.id)).filter((p): p is Player => !!p && p.zone === m.zone);
  }

  private tickMatch(m: Match, dt: number) {
    m.t -= dt;
    if (m.state === 'countdown') {
      if (m.t <= 0) {
        m.state = 'fight';
        m.t = MATCH_TIME;
        for (const p of [...this.players(m, 0), ...this.players(m, 1)]) {
          p.frozen = false;
          p.session.send({ t: 'match', state: 'fight', secs: MATCH_TIME, tourney: m.tourney });
        }
      }
      // A player who leaves during the countdown forfeits.
      const alive0 = this.players(m, 0).length, alive1 = this.players(m, 1).length;
      if (alive0 === 0 || alive1 === 0) this.finish(m, alive0 === 0 && alive1 === 0 ? -1 : alive0 === 0 ? 1 : 0);
      return;
    }
    if (m.state === 'fight') {
      const alive = [0, 1].map(t => this.players(m, t as 0 | 1).filter(p => !p.dead));
      if (alive[0].length === 0 || alive[1].length === 0) {
        this.finish(m, alive[0].length === 0 && alive[1].length === 0 ? -1 : alive[0].length === 0 ? 1 : 0);
      } else if (m.t <= 0) {
        const frac = alive.map(team => team.reduce((s, p) => s + p.hp / p.mhp, 0) / m.teams[0].length);
        this.finish(m, Math.abs(frac[0] - frac[1]) < 0.01 ? -1 : frac[0] > frac[1] ? 0 : 1);
      }
      return;
    }
    if (m.state === 'end' && m.t <= 0) this.cleanup(m);
  }

  private finish(m: Match, winner: 0 | 1 | -1) {
    if (m.state === 'end') return;
    m.state = 'end';
    m.winner = winner;
    m.t = RETURN_DELAY;
    const avg = (team: CharacterData[]) => team.reduce((s, c) => s + c.rating, 0) / team.length;
    const ra = avg(m.teams[0]), rb = avg(m.teams[1]);
    const delta = m.ranked ? eloDelta(ra, rb, winner === -1 ? 0.5 : winner === 0 ? 1 : 0) : 0;
    m.teams.forEach((team, ti) => {
      for (const c of team) {
        const won = winner === ti;
        const d = ti === 0 ? delta : -delta;
        if (m.ranked) {
          c.rating = Math.max(0, c.rating + d);
          if (winner !== -1) { if (won) c.arenaWins++; else c.arenaLosses++; }
          c.honor += won ? 25 : 5;
          c.gold += won ? 20 : 0;
        }
        this.game.store.saveChar(c);
        const pl = this.game.online.get(c.id);
        if (pl) {
          pl.frozen = true;
          pl.session.send({ t: 'match', state: 'end', result: winner === -1 ? 'draw' : won ? 'win' : 'loss', ratingDelta: m.ranked ? d : undefined, tourney: m.tourney });
          this.game.sendChar(pl);
        }
      }
    });
    m.onEnd?.(winner, m);
  }

  private cleanup(m: Match) {
    for (const team of m.teams) {
      for (const c of team) {
        this.byChar.delete(c.id);
        const pl = this.game.online.get(c.id);
        if (pl && pl.zone === m.zone) {
          const ret = m.returns.get(c.id)!;
          pl.team = 0;
          pl.frozen = false;
          pl.dead = false;
          pl.hp = pl.mhp; pl.mp = pl.mmp;
          const z = this.game.zones.get(ret.zone) ?? this.game.zones.get('town')!;
          this.game.transfer(pl, z, ret.x, ret.z);
        }
        if (pl) this.push(pl);
      }
    }
    this.matches.delete(m.id);
    this.game.destroyInstance(m.zone);
  }

  /** Cleans up match bookkeeping when a player in a match disconnects. */
  matchOf(charId: string) { return this.byChar.get(charId); }
}
