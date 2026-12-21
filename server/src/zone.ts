// A zone (static world area or instance) and its authoritative simulation.
import {
  CLASSES, MONSTERS, PETS, SKILLS, ST, POTION_HEAL, POTION_CD,
  armorFactor, computeStats, grantXp, monsterArmor, monsterDmg, monsterHp, mulberry32, rollLoot, xpLevelFactor, zoneObstacles,
  type EntSnap, type FxEvent, type MonsterDef, type Obstacle, type SelfState, type SkillDef, type ZoneDef, type ZoneInfo, type Item,
} from '@mb/shared';
import {
  Loot, Monster, Npc, Pet, Player, Portal, Projectile, Telegraph, Unit, type AnyEnt, type DamageInfo,
} from './entities';

export interface ZoneHost {
  sameParty(a: Player, b: Player): boolean;
  partyMembersInZone(p: Player): Player[];
  onPortal(p: Player, portal: Portal): void;
  onPlayerDeath(zone: Zone, victim: Player, killer: Player | null): void;
  onBossKilled(zone: Zone, boss: Monster): void;
  onCharChanged(p: Player): void;
  onLevelUp(p: Player): void;
}

const LEASH = 28;
const INTEREST = 48;
const GCD = 0.25;

const dist2 = (ax: number, az: number, bx: number, bz: number) => (ax - bx) ** 2 + (az - bz) ** 2;
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.sqrt(dist2(a.x, a.z, b.x, b.z));
const roll = (r: [number, number], rng: () => number) => r[0] + rng() * (r[1] - r[0]);

export class Zone {
  readonly ents = new Map<number, AnyEnt>();
  readonly players = new Set<Player>();
  readonly obstacles: Obstacle[];
  readonly rng = mulberry32((Math.random() * 2 ** 31) | 0);
  fx: FxEvent[] = [];
  time = 0; // seconds since zone creation
  emptySince = 0;
  /** Arena instances: when true, hostility is decided by team. */
  arena = false;
  boss: Monster | null = null;
  onTick: ((dt: number) => void) | null = null;

  constructor(readonly id: string, readonly def: ZoneDef, readonly host: ZoneHost) {
    this.obstacles = zoneObstacles(def);
    for (const p of def.portals) this.add(new Portal(p.x, p.z, p.to, p.tx, p.tz, p.label));
    for (const n of def.npcs) this.add(new Npc(n.x, n.z, n.name, n.role));
    def.camps.forEach((c, i) => {
      for (let k = 0; k < c.count; k++) {
        const a = (k / c.count) * Math.PI * 2;
        const sp = c.spread ?? 3;
        this.spawnMonster(MONSTERS[c.type], c.level, c.x + Math.cos(a) * sp, c.z + Math.sin(a) * sp, i);
      }
    });
    if (def.boss) {
      this.boss = this.spawnMonster(MONSTERS[def.boss.type], def.boss.level, def.boss.x, def.boss.z, -2);
      this.boss.noRespawn = true;
    }
  }

  info(): ZoneInfo {
    return { id: this.id, def: this.def.id, name: this.def.name, w: this.def.w, h: this.def.h, seed: this.def.seed, pvp: this.def.pvp, safe: this.def.safe, theme: this.def.theme };
  }

  add<T extends AnyEnt>(e: T): T { this.ents.set(e.id, e); return e; }
  remove(e: AnyEnt) { this.ents.delete(e.id); }
  unit(id: number | null): Unit | null {
    if (id == null) return null;
    const e = this.ents.get(id);
    return e instanceof Unit ? e : null;
  }

  spawnMonster(def: MonsterDef, level: number, x: number, z: number, campId: number): Monster {
    const m = new Monster(def, x, z);
    m.campId = campId;
    m.level = level;
    this.resetMonster(m);
    m.x = x; m.z = z;
    return this.add(m);
  }

  private resetMonster(m: Monster) {
    const d = m.def;
    m.mhp = monsterHp(d, m.level) * (d.boss ? 1 : 1);
    m.hp = m.mhp;
    m.dmg = monsterDmg(d, m.level);
    m.armor = monsterArmor(d, m.level);
    m.speed = d.speed;
    m.atkRange = d.atkRange;
    m.atkSpeed = d.atkSpeed;
    m.radius = d.radius;
    m.ranged = !!d.ranged;
    m.projSpeed = d.projectileSpeed ?? 16;
    m.dead = false;
    m.buffs = [];
    m.threat.clear();
    m.targetId = null;
    m.returning = false;
    m.phase = 0;
    m.enraged = false;
    m.engagedAt = 0;
    m.abilityCds = { breath: 8, rain: 14, pulse: 12 };
  }

  // ------------------------------------------------------------------ players
  addPlayer(p: Player, x: number, z: number) {
    p.x = x; p.z = z;
    p.dest = null; p.dir = null; p.targetId = null; p.pickupId = null; p.dash = null;
    p.buffs = p.buffs.filter(b => !b.stealth);
    this.players.add(p);
    this.add(p);
    this.resolveCollision(p);
  }

  removePlayer(p: Player) {
    this.players.delete(p);
    this.remove(p);
    for (const e of this.ents.values()) {
      if (e instanceof Pet && e.owner === p) this.remove(e);
      if (e instanceof Monster) e.threat.delete(p.id);
    }
    if (this.players.size === 0) this.emptySince = this.time;
  }

  applyStats(p: Player) {
    const s = computeStats(p.char);
    const hpFrac = p.mhp > 0 ? p.hp / p.mhp : 1;
    const mpFrac = p.mmp > 0 ? p.mp / p.mmp : 1;
    p.stats = s;
    p.level = p.char.level;
    p.mhp = s.maxHp; p.mmp = s.maxMp;
    p.hp = Math.min(p.mhp, Math.max(p.dead ? 0 : 1, Math.round(hpFrac * p.mhp)));
    p.mp = Math.round(mpFrac * p.mmp);
    p.dmg = [s.dmgMin, s.dmgMax];
    p.armor = s.armor; p.crit = s.crit; p.atkSpeed = s.atkSpeed; p.atkRange = s.atkRange;
    p.speed = s.moveSpeed; p.lifeSteal = s.lifeSteal;
    const cls = CLASSES[p.char.cls];
    p.ranged = cls.ranged; p.projSpeed = cls.projectileSpeed ?? 20;
    p.radius = 0.6;
  }

  // ------------------------------------------------------------------ hostility
  ownerOf(u: Unit): Player | null {
    if (u instanceof Player) return u;
    if (u instanceof Pet) return u.owner;
    return null;
  }

  hostile(a: Unit, b: Unit): boolean {
    if (a === b || a.dead || b.dead) return false;
    const pa = this.ownerOf(a), pb = this.ownerOf(b);
    if (!pa && !pb) return false;
    if (!pa || !pb) return true;
    if (pa === pb) return false;
    if (this.arena) return pa.team !== pb.team;
    if (!this.def.pvp) return false;
    if (this.host.sameParty(pa, pb)) return false;
    if (pa.char.guildId && pa.char.guildId === pb.char.guildId) return false;
    return true;
  }

  friendly(a: Unit, b: Unit): boolean {
    if (a.dead || b.dead) return false;
    const pa = this.ownerOf(a), pb = this.ownerOf(b);
    if (!pa || !pb) return false;
    return !this.hostile(pa, pb) && (pa === pb || this.host.sameParty(pa, pb) || (this.arena && pa.team === pb.team));
  }

  // ------------------------------------------------------------------ main loop
  tick(dt: number) {
    this.time += dt;
    const now = this.time;
    for (const e of [...this.ents.values()]) {
      if (e instanceof Player) this.tickPlayer(e, dt, now);
      else if (e instanceof Monster) this.tickMonster(e, dt, now);
      else if (e instanceof Pet) this.tickPet(e, dt, now);
      else if (e instanceof Projectile) this.tickProjectile(e, dt);
      else if (e instanceof Telegraph) {
        e.elapsed += dt;
        if (e.elapsed >= e.delay) { this.remove(e); e.fire(); }
      } else if (e instanceof Loot) {
        if (now >= e.expires) this.remove(e);
      }
      if (e instanceof Unit && !e.dead) this.tickBuffs(e, now);
    }
    this.onTick?.(dt);
  }

  private tickBuffs(u: Unit, now: number) {
    for (const b of u.buffs) {
      if (b.dot && now >= b.dot.next) {
        b.dot.next = now + 1;
        const src = this.unit(b.dot.srcId);
        this.applyDamage(u, src, b.dot.perTick, false, { noCrit: true }, true);
      }
      if (b.hot && now >= b.hot.next) {
        b.hot.next = now + 1;
        this.heal(u, b.hot.perTick);
      }
    }
    if (u.dead) return;
    u.buffs = u.buffs.filter(b => b.until > now);
  }

  // ------------------------------------------------------------------ movement
  private moveToward(u: Unit, tx: number, tz: number, dt: number, stopAt = 0.05): boolean {
    const dx = tx - u.x, dz = tz - u.z;
    const d = Math.hypot(dx, dz);
    if (d <= stopAt) { u.moving = false; return true; }
    const step = Math.min(d - stopAt * 0.5, u.moveSpeed * dt);
    u.x += (dx / d) * step;
    u.z += (dz / d) * step;
    u.f = Math.atan2(dx, dz);
    u.moving = true;
    this.resolveCollision(u);
    this.separateFromLarge(u);
    return d - step <= stopAt;
  }

  /** Large monsters (golems, bosses) have solid bodies; smaller units may overlap freely. */
  private separateFromLarge(u: Unit) {
    for (const e of this.ents.values()) {
      if (!(e instanceof Monster) || e === u || e.dead || e.radius < 1.2) continue;
      const dx = u.x - e.x, dz = u.z - e.z;
      const min = (e.radius + u.radius) * 0.85;
      const d2 = dx * dx + dz * dz;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 0.001;
        u.x = e.x + (dx / d) * min;
        u.z = e.z + (dz / d) * min;
      }
    }
  }

  resolveCollision(u: { x: number; z: number; radius?: number }) {
    const r = u.radius ?? 0.5;
    for (const o of this.obstacles) {
      const dx = u.x - o.x, dz = u.z - o.z;
      const min = o.r + r;
      const d2 = dx * dx + dz * dz;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 0.001;
        u.x = o.x + (dx / d) * min;
        u.z = o.z + (dz / d) * min;
      }
    }
    u.x = Math.max(1, Math.min(this.def.w - 1, u.x));
    u.z = Math.max(1, Math.min(this.def.h - 1, u.z));
  }

  // ------------------------------------------------------------------ players
  private tickPlayer(p: Player, dt: number, now: number) {
    p.cds = p.cds.map(c => Math.max(0, c - dt));
    p.gcd = Math.max(0, p.gcd - dt);
    p.potCd = Math.max(0, p.potCd - dt);
    p.atkCd = Math.max(0, p.atkCd - dt);
    if (p.dead) { p.moving = false; return; }
    const regenMult = this.def.safe ? 6 : now - p.lastCombat > 6 ? 2 : 1;
    p.hp = Math.min(p.mhp, p.hp + p.stats.hpRegen * regenMult * dt);
    p.mp = Math.min(p.mmp, p.mp + p.stats.mpRegen * (this.def.safe ? 4 : 1) * dt);
    if (p.frozen) { p.moving = false; return; }

    if (p.dash) {
      const arrived = this.moveToward(p, p.dash.x, p.dash.z, dt * (p.dash.speed / p.moveSpeed), 0.3);
      if (arrived || p.stunned) {
        const skill = SKILLS[p.dash.skill];
        p.dash = null;
        if (skill) this.aoeImpact(p, p.x, p.z, skill);
      }
      return;
    }
    if (p.rooted) { p.moving = false; return; }

    // Portals: step on to travel.
    for (const e of this.ents.values()) {
      if (e instanceof Portal && dist2(p.x, p.z, e.x, e.z) < 2.2 * 2.2 && (p.dest || p.dir)) {
        p.dest = null; p.dir = null;
        this.host.onPortal(p, e);
        return;
      }
    }

    if (p.pickupId != null) {
      const l = this.ents.get(p.pickupId);
      if (!(l instanceof Loot)) { p.pickupId = null; }
      else if (dist(p, l) <= 1.8) { this.pickup(p, l); p.pickupId = null; p.moving = false; }
      else { this.moveToward(p, l.x, l.z, dt); }
      return;
    }

    if (p.targetId != null) {
      const t = this.unit(p.targetId);
      if (!t || !this.hostile(p, t) || (t.stealthed && this.ownerOf(t))) { p.targetId = null; p.moving = false; return; }
      const reach = p.atkRange + t.radius + p.radius;
      if (dist(p, t) > reach) { this.moveToward(p, t.x, t.z, dt, reach * 0.9); return; }
      p.moving = false;
      p.f = Math.atan2(t.x - p.x, t.z - p.z);
      if (p.atkCd <= 0) { this.basicAttack(p, t); p.atkCd = 1 / p.atkSpeed; }
      return;
    }

    if (p.dir) {
      this.moveToward(p, p.x + p.dir.x * 2, p.z + p.dir.z * 2, dt, 0);
      return;
    }
    if (p.dest) {
      if (this.moveToward(p, p.dest.x, p.dest.z, dt)) p.dest = null;
      return;
    }
    p.moving = false;
  }

  private basicAttack(a: Unit, t: Unit) {
    a.anim++;
    a.lastCombat = this.time;
    this.breakStealth(a);
    const base = roll(a.dmg, this.rng) * a.dmgMult;
    let crit = this.rng() < a.crit;
    if (a instanceof Player && a.hasBuff(b => !!b.nextCrit)) { crit = true; a.buffs = a.buffs.filter(b => !b.nextCrit); }
    const amount = crit ? base * 1.75 : base;
    if (a.ranged) {
      const d = dist(a, t) || 1;
      const visual = a instanceof Player ? `atk_${a.char.cls}` : `atk_${a.type}`;
      this.add(new Projectile(a.id, a.x, a.z, ((t.x - a.x) / d) * a.projSpeed, ((t.z - a.z) / d) * a.projSpeed, a.atkRange + 4, 0.5, visual, amount, crit));
    } else {
      this.applyDamage(t, a, amount, crit);
    }
  }

  breakStealth(u: Unit) {
    if (u.stealthed) u.buffs = u.buffs.filter(b => !b.stealth);
  }

  usePotion(p: Player): string | null {
    if (p.dead) return 'You are dead.';
    if (p.potCd > 0) return null; // ignore spam while on cooldown
    const idx = p.char.inventory.findIndex(i => i?.slot === 'potion');
    if (idx < 0) return 'No potions. Buy some from the Merchant in town.';
    const it = p.char.inventory[idx]!;
    it.qty = (it.qty ?? 1) - 1;
    if (it.qty <= 0) p.char.inventory[idx] = null;
    this.heal(p, p.mhp * POTION_HEAL);
    p.potCd = POTION_CD;
    this.host.onCharChanged(p);
    return null;
  }

  // ------------------------------------------------------------------ skills
  castSkill(p: Player, slot: number, tx: number, tz: number, targetId?: number): string | null {
    const skillId = CLASSES[p.char.cls].skills[slot];
    const sk = skillId ? SKILLS[skillId] : undefined;
    if (!sk) return 'Unknown skill.';
    if (p.dead) return 'You are dead.';
    if (p.stunned || p.frozen) return 'You cannot act now.';
    if (p.cds[slot] > 0 || p.gcd > 0) return null; // silently ignore spam
    if (p.mp < sk.mana) return 'Not enough mana.';
    if (this.def.safe && sk.kind !== 'buff' && sk.kind !== 'heal' && sk.kind !== 'blink' && sk.kind !== 'summon') return 'You cannot fight in town.';
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return 'Bad target.';

    // clamp target point to skill range
    let dx = tx - p.x, dz = tz - p.z;
    let d = Math.hypot(dx, dz);
    if (d < 0.01) { dx = Math.sin(p.f); dz = Math.cos(p.f); d = 1; tx = p.x + dx; tz = p.z + dz; }
    const nx = dx / d, nz = dz / d;
    if (sk.range > 0 && d > sk.range) { tx = p.x + nx * sk.range; tz = p.z + nz * sk.range; d = sk.range; }

    const ok = this.executeSkill(p, sk, tx, tz, nx, nz, targetId);
    if (ok !== null) return ok;
    p.mp -= sk.mana;
    p.cdMax[slot] = sk.cd * (1 - p.stats.cdr);
    p.cds[slot] = p.cdMax[slot];
    p.gcd = GCD;
    p.f = Math.atan2(nx, nz);
    p.anim++;
    p.lastCombat = this.time;
    if (sk.kind !== 'buff' || !sk.buff?.stealth) this.breakStealth(p);
    this.fx.push({ k: 'cast', id: p.id, skill: sk.id, x: tx, z: tz });
    return null;
  }

  private skillDamage(p: Unit, sk: SkillDef) {
    let crit = this.rng() < p.crit;
    if (p.hasBuff(b => !!b.nextCrit)) { crit = true; p.buffs = p.buffs.filter(b => !b.nextCrit); }
    const v = roll(p.dmg, this.rng) * (sk.mult ?? 1) * p.dmgMult;
    return { amount: crit ? v * 1.75 : v, crit };
  }

  private executeSkill(p: Player, sk: SkillDef, tx: number, tz: number, nx: number, nz: number, targetId?: number): string | null {
    switch (sk.kind) {
      case 'projectile': {
        const n = sk.count ?? 1;
        const base = Math.atan2(nx, nz);
        for (let i = 0; i < n; i++) {
          const ang = n === 1 ? base : base - (sk.spread ?? 0) / 2 + ((sk.spread ?? 0) * i) / (n - 1);
          const { amount, crit } = this.skillDamage(p, sk);
          const sp = sk.speed ?? 20;
          this.add(new Projectile(p.id, p.x, p.z, Math.sin(ang) * sp, Math.cos(ang) * sp, sk.range, sk.radius ?? 0.5, sk.id, amount, crit, { effect: sk.effect, skill: sk.id }));
        }
        return null;
      }
      case 'aoePoint': {
        const tg = new Telegraph(tx, tz, sk.radius ?? 3, sk.delay ?? 1, sk.id, false, () => this.aoeImpact(p, tx, tz, sk));
        this.add(tg);
        return null;
      }
      case 'selfAoe': {
        this.aoeImpact(p, p.x, p.z, sk);
        if (sk.buff) this.applyGroupBuff(p, sk);
        return null;
      }
      case 'cone': {
        const facing = Math.atan2(nx, nz);
        for (const u of this.unitsNear(p.x, p.z, (sk.range ?? 3) + 1.5)) {
          if (!this.hostile(p, u)) continue;
          const ang = Math.atan2(u.x - p.x, u.z - p.z);
          let diff = Math.abs(ang - facing);
          if (diff > Math.PI) diff = 2 * Math.PI - diff;
          if (diff <= (sk.arc ?? 1.5) / 2 || dist(p, u) < u.radius + p.radius + 0.3) {
            const { amount, crit } = this.skillDamage(p, sk);
            this.applyDamage(u, p, amount, crit, { effect: sk.effect, skill: sk.id });
          }
        }
        return null;
      }
      case 'dash': {
        p.dash = { x: tx, z: tz, speed: sk.speed ?? 30, skill: sk.id };
        p.targetId = null; p.dest = null; p.dir = null;
        return null;
      }
      case 'blink': {
        p.x = tx; p.z = tz;
        this.resolveCollision(p);
        p.dest = null; p.dash = null;
        if (sk.buff) this.applyBuff(p, sk);
        return null;
      }
      case 'strike': {
        let t = this.unit(targetId ?? null);
        const reach = (u: Unit) => dist(p, u) <= sk.range + u.radius + p.radius;
        if (!t || !this.hostile(p, t) || !reach(t)) {
          t = null;
          let best = Infinity;
          for (const u of this.unitsNear(p.x, p.z, sk.range + 3)) {
            if (!this.hostile(p, u) || !reach(u) || (u.stealthed && this.ownerOf(u))) continue;
            const dd = dist2(u.x, u.z, tx, tz);
            if (dd < best) { best = dd; t = u; }
          }
        }
        if (!t) return 'No enemy in range.';
        const { amount, crit } = this.skillDamage(p, sk);
        p.f = Math.atan2(t.x - p.x, t.z - p.z);
        this.applyDamage(t, p, amount, crit, { effect: sk.effect, skill: sk.id });
        p.targetId = t.id;
        return null;
      }
      case 'buff':
        if (sk.buff?.party) this.applyGroupBuff(p, sk); else this.applyBuff(p, sk);
        if (sk.buff?.stealth) {
          for (const e of this.ents.values()) {
            if (e instanceof Monster) { e.threat.delete(p.id); if (e.targetId === p.id) e.targetId = null; }
          }
        }
        return null;
      case 'heal': {
        const amt = (u: Unit) => u.mhp * (sk.heal ?? 0.2) * p.stats.spellPower * 0.75;
        for (const u of this.groupNear(p, sk.radius ?? 8)) {
          this.heal(u, amt(u));
          if (sk.hot) u.addBuff({ key: 'hot_' + sk.id, until: this.time + 5, hot: { perTick: (u.mhp * sk.hot) / 5, next: this.time + 1 } });
        }
        return null;
      }
      case 'summon': {
        const def = PETS[sk.summon as keyof typeof PETS];
        for (const e of this.ents.values()) if (e instanceof Pet && e.owner === p) this.remove(e);
        const pet = new Pet(p, this.time + def.dur);
        pet.name = `${p.name}'s ${def.name}`;
        pet.type = sk.summon!;
        pet.level = p.level;
        pet.mhp = pet.hp = Math.round(p.mhp * def.hpMult);
        pet.dmg = [p.dmg[0] * def.dmgMult + p.level, p.dmg[1] * def.dmgMult + p.level];
        pet.armor = p.armor;
        pet.speed = def.speed; pet.atkRange = def.atkRange; pet.atkSpeed = def.atkSpeed; pet.radius = def.radius;
        pet.x = p.x + Math.sin(p.f + 1.2) * 1.5; pet.z = p.z + Math.cos(p.f + 1.2) * 1.5;
        this.resolveCollision(pet);
        this.add(pet);
        return null;
      }
    }
    return 'Unknown skill.';
  }

  private groupNear(p: Player, r: number): Unit[] {
    const out: Unit[] = [];
    for (const u of this.unitsNear(p.x, p.z, r)) {
      if (u === p || this.friendly(p, u)) out.push(u);
    }
    if (!out.includes(p)) out.push(p);
    return out;
  }

  private applyBuff(u: Unit, sk: SkillDef) {
    const b = sk.buff!;
    u.addBuff({ key: sk.id, until: this.time + b.dur, dmgMult: b.dmgMult, dmgTaken: b.dmgTaken, speedMult: b.speedMult, armorAdd: b.armorAdd, stealth: b.stealth, nextCrit: b.nextCrit });
  }
  private applyGroupBuff(p: Player, sk: SkillDef) {
    if (!sk.buff?.party) { this.applyBuff(p, sk); return; }
    for (const u of this.groupNear(p, sk.radius ?? 10)) this.applyBuff(u, sk);
  }

  private aoeImpact(src: Unit, x: number, z: number, sk: SkillDef) {
    const r = sk.radius ?? 3;
    this.fx.push({ k: 'boom', x, z, r, color: sk.color });
    if (!sk.mult) return;
    for (const u of this.unitsNear(x, z, r + 2)) {
      if (!this.hostile(src, u)) continue;
      if (dist2(u.x, u.z, x, z) > (r + u.radius) ** 2) continue;
      const { amount, crit } = this.skillDamage(src, sk);
      this.applyDamage(u, src, amount, crit, { effect: sk.effect, skill: sk.id });
      if (sk.effect?.taunt && u instanceof Monster && src instanceof Player) {
        u.tauntBy = { id: src.id, until: this.time + sk.effect.taunt };
        u.threat.set(src.id, (u.threat.get(src.id) ?? 0) + 500);
      }
    }
  }

  *unitsNear(x: number, z: number, r: number): Generator<Unit> {
    const r2 = r * r;
    for (const e of this.ents.values()) {
      if (e instanceof Unit && !e.dead && dist2(e.x, e.z, x, z) <= r2) yield e;
    }
  }

  // ------------------------------------------------------------------ damage
  applyDamage(t: Unit, src: Unit | null, raw: number, crit: boolean, info: DamageInfo = {}, isDot = false) {
    if (t.dead) return;
    if (src && !isDot && !this.hostile(src, t)) return;
    if (t instanceof Player && t.frozen) return;
    const lvl = src?.level ?? t.level;
    let amount = raw * (isDot ? 1 : armorFactor(t.armorTotal, lvl)) * t.dmgTakenMult;
    if (src instanceof Monster && src.enraged) amount *= 2;
    // PvP damage dampening keeps fights from ending in one combo.
    if (src && this.ownerOf(src) && this.ownerOf(t)) amount *= 0.6;
    amount = Math.max(1, Math.round(amount));
    t.hp -= amount;
    t.lastCombat = this.time;
    if (src) src.lastCombat = this.time;
    this.fx.push({ k: 'dmg', id: t.id, v: amount, crit: crit || undefined, src: src?.id });

    if (src && src.lifeSteal > 0 && !isDot) this.heal(src, amount * src.lifeSteal, true);
    if (t instanceof Monster && src) {
      const owner = this.ownerOf(src);
      const threatSrc = owner && src instanceof Pet ? src : src;
      t.threat.set(threatSrc.id, (t.threat.get(threatSrc.id) ?? 0) + amount * (owner?.char.cls === 'vanguard' ? 2 : 1));
      if (!t.engagedAt) t.engagedAt = this.time;
    }
    if (info.effect && src) {
      const e = info.effect;
      if (e.stun && !(t instanceof Monster && t.def.boss)) t.addBuff({ key: 'stun', until: this.time + e.stun, stun: true });
      if (e.slow) t.addBuff({ key: 'slow', until: this.time + e.slow.dur, slow: t instanceof Monster && t.def.boss ? e.slow.pct / 2 : e.slow.pct });
      if (e.dot) {
        const total = roll(src.dmg, this.rng) * e.dot.mult * src.dmgMult;
        t.addBuff({ key: 'dot_' + (info.skill ?? 'x') + src.id, until: this.time + e.dot.dur + 0.05, dot: { perTick: total / e.dot.dur, srcId: src.id, next: this.time + 1 } });
      }
    }
    if (t.hp <= 0) this.kill(t, src);
  }

  heal(u: Unit, amount: number, silent = false) {
    if (u.dead) return;
    const before = u.hp;
    u.hp = Math.min(u.mhp, u.hp + amount);
    const v = Math.round(u.hp - before);
    if (!silent && v > 0) this.fx.push({ k: 'heal', id: u.id, v });
  }

  private kill(t: Unit, src: Unit | null) {
    t.hp = 0;
    t.dead = true;
    t.buffs = [];
    t.moving = false;
    t.targetId = null;
    this.fx.push({ k: 'die', id: t.id });
    const killer = src ? this.ownerOf(src) : null;
    if (t instanceof Monster) {
      if (killer) this.rewardKill(killer, t);
      if (t.def.boss) { this.host.onBossKilled(this, t); }
      t.respawnAt = t.noRespawn ? Infinity : this.time + (t.def.elite ? 45 : 18);
      if (t.noRespawn && t !== this.boss) this.remove(t);
    } else if (t instanceof Player) {
      t.dash = null; t.dest = null; t.dir = null; t.pickupId = null;
      t.diedAt = this.time;
      for (const e of this.ents.values()) {
        if (e instanceof Monster) { e.threat.delete(t.id); if (e.targetId === t.id) e.targetId = null; }
        if (e instanceof Pet && e.owner === t) this.remove(e);
      }
      this.host.onPlayerDeath(this, t, killer);
    } else if (t instanceof Pet) {
      this.remove(t);
    }
  }

  private rewardKill(killer: Player, m: Monster) {
    const group = this.host.partyMembersInZone(killer).filter(p => !p.dead && dist(p, m) < 40);
    if (!group.includes(killer)) group.push(killer);
    const bonus = group.length > 1 ? 1 + 0.15 * group.length : 1;
    const baseXp = m.def.xp * (1 + (m.level - 1) * 0.35) * bonus / group.length;
    const gold = Math.round(roll(m.def.gold, this.rng) * (1 + m.level * 0.1));
    const goldEach = Math.max(1, Math.floor(gold / group.length));
    for (const p of group) {
      const xp = Math.round(baseXp * xpLevelFactor(p.char.level, m.level));
      const lv = grantXp(p.char, xp);
      p.char.gold += goldEach;
      if (lv > 0) {
        this.applyStats(p);
        p.hp = p.mhp; p.mp = p.mmp;
        this.fx.push({ k: 'lvl', id: p.id, lv: p.char.level });
        this.host.onLevelUp(p);
      }
      this.host.onCharChanged(p);
    }
    // Loot: bosses drop personal loot for everyone present (handled in onBossKilled).
    if (m.def.boss) return;
    const owners = new Set(group.map(p => p.id));
    const drops = m.def.elite ? 2 : 1;
    for (let i = 0; i < drops; i++) {
      const item = rollLoot(m.level, this.rng, { elite: m.def.elite, cls: killer.char.cls });
      if (item) this.dropLoot(m.x + (this.rng() - 0.5) * 2, m.z + (this.rng() - 0.5) * 2, item, owners);
    }
  }

  dropLoot(x: number, z: number, item: Item, owners: Set<number> | null) {
    const l = new Loot(x, z, item, owners, this.time + 30, this.time + 120);
    this.resolveCollision(l as unknown as { x: number; z: number });
    this.add(l);
    return l;
  }

  pickup(p: Player, l: Loot) {
    if (l.owners && !l.owners.has(p.id) && this.time < l.freeAt) { p.session.toast('That item belongs to someone else.', 'bad'); return; }
    const inv = p.char.inventory;
    if (l.item.slot === 'potion') {
      const stack = inv.find(i => i?.slot === 'potion');
      if (stack) { stack.qty = (stack.qty ?? 1) + (l.item.qty ?? 1); this.remove(l); this.host.onCharChanged(p); return; }
    }
    const idx = inv.findIndex(i => i === null);
    if (idx < 0) { p.session.toast('Inventory full.', 'bad'); return; }
    inv[idx] = l.item;
    this.remove(l);
    p.session.toast(`Picked up ${l.item.name}`, 'loot');
    this.host.onCharChanged(p);
  }

  // ------------------------------------------------------------------ projectiles
  private tickProjectile(pr: Projectile, dt: number) {
    const step = Math.hypot(pr.vx, pr.vz) * dt;
    const owner = this.unit(pr.ownerId);
    const steps = Math.max(1, Math.ceil(step / 0.5));
    for (let i = 0; i < steps; i++) {
      pr.x += (pr.vx * dt) / steps;
      pr.z += (pr.vz * dt) / steps;
      pr.traveled += step / steps;
      for (const o of this.obstacles) {
        if (o.kind !== 'tree' && dist2(pr.x, pr.z, o.x, o.z) < o.r * o.r) { this.remove(pr); return; }
      }
      for (const e of this.ents.values()) {
        if (!(e instanceof Unit) || e.dead || pr.hit.has(e.id) || e.id === pr.ownerId) continue;
        if (owner ? !this.hostile(owner, e) : !this.ownerOf(e)) continue;
        if (dist2(pr.x, pr.z, e.x, e.z) <= (pr.radius + e.radius) ** 2) {
          if (owner) this.applyDamage(e, owner, pr.damage, pr.crit, pr.info);
          if (pr.info.skill) this.fx.push({ k: 'boom', x: pr.x, z: pr.z, r: 1, color: SKILLS[pr.info.skill]?.color ?? '#fff' });
          this.remove(pr);
          return;
        }
      }
    }
    if (pr.traveled >= pr.range || pr.x < 0 || pr.z < 0 || pr.x > this.def.w || pr.z > this.def.h) this.remove(pr);
  }

  // ------------------------------------------------------------------ monsters
  private validTarget(m: Monster, u: Unit | null): u is Unit {
    return !!u && !u.dead && this.ents.has(u.id) && !u.stealthed && this.hostile(m, u) && !(u instanceof Player && u.frozen);
  }

  private tickMonster(m: Monster, dt: number, now: number) {
    m.atkCd = Math.max(0, m.atkCd - dt);
    m.slamCd = Math.max(0, m.slamCd - dt);
    if (m.dead) {
      if (now >= m.respawnAt) { this.resetMonster(m); m.x = m.spawnX; m.z = m.spawnZ; }
      return;
    }
    if (m.stunned) { m.moving = false; return; }

    if (m.returning) {
      m.hp = Math.min(m.mhp, m.hp + m.mhp * 0.25 * dt);
      if (this.moveToward(m, m.spawnX, m.spawnZ, dt * 1.5, 0.5)) { m.returning = false; m.hp = m.mhp; }
      return;
    }

    // Target selection
    let target: Unit | null = null;
    if (m.tauntBy && m.tauntBy.until > now) {
      const t = this.unit(m.tauntBy.id);
      if (this.validTarget(m, t)) target = t;
    }
    if (!target) {
      let best = -1;
      for (const [id, th] of m.threat) {
        const u = this.unit(id);
        if (!this.validTarget(m, u)) { m.threat.delete(id); continue; }
        if (th > best) { best = th; target = u; }
      }
    }
    if (!target) {
      let bestD = m.def.aggro * m.def.aggro;
      for (const p of this.players) {
        if (!this.validTarget(m, p)) continue;
        const d = dist2(m.x, m.z, p.x, p.z);
        if (d < bestD) { bestD = d; target = p; }
      }
      if (target) {
        m.threat.set(target.id, 1);
        // Social aggro: wake the rest of the camp.
        if (m.campId >= 0) {
          for (const e of this.ents.values()) {
            if (e instanceof Monster && e !== m && e.campId === m.campId && !e.dead && !e.threat.size) e.threat.set(target.id, 1);
          }
        }
      }
    }

    if (!target) {
      m.targetId = null;
      if (m.def.boss && m.engagedAt) this.resetBoss(m);
      // idle wander
      if (now >= m.wanderAt && !m.def.boss) {
        m.wanderAt = now + 3 + this.rng() * 5;
        m.dest = { x: m.spawnX + (this.rng() - 0.5) * 5, z: m.spawnZ + (this.rng() - 0.5) * 5 };
      }
      if (m.dest) { m.speed = m.def.speed * 0.35; if (this.moveToward(m, m.dest.x, m.dest.z, dt)) m.dest = null; m.speed = m.def.speed; }
      else m.moving = false;
      return;
    }
    m.dest = null;
    m.targetId = target.id;
    m.lastCombat = now;
    if (!m.engagedAt) m.engagedAt = now;

    if (!m.def.boss && dist2(m.x, m.z, m.spawnX, m.spawnZ) > LEASH * LEASH) {
      m.returning = true; m.threat.clear(); m.targetId = null; m.buffs = [];
      return;
    }

    if (m.def.boss) { this.bossAbilities(m, target, now, dt); if (m.rooted) return; }

    if (m.def.slam && m.slamCd <= 0 && dist(m, target) < m.def.slam.radius) {
      const slam = m.def.slam;
      m.slamCd = slam.cd;
      m.addBuff({ key: 'channel', until: now + slam.delay, root: true });
      const mx = m.x, mz = m.z;
      this.add(new Telegraph(mx, mz, slam.radius, slam.delay, 'slam', true, () => {
        if (m.dead) return;
        this.fx.push({ k: 'boom', x: mx, z: mz, r: slam.radius, color: '#c9a36b' });
        for (const u of this.unitsNear(mx, mz, slam.radius + 1)) {
          if (this.hostile(m, u) && dist2(u.x, u.z, mx, mz) <= (slam.radius + u.radius) ** 2) {
            this.applyDamage(u, m, roll(m.dmg, this.rng) * slam.mult, false, { effect: { stun: 0.6 } });
          }
        }
      }));
      return;
    }
    if (m.rooted) return;

    const reach = m.atkRange + target.radius + m.radius;
    if (dist(m, target) > reach) {
      this.moveToward(m, target.x, target.z, dt, reach * 0.85);
    } else {
      m.moving = false;
      m.f = Math.atan2(target.x - m.x, target.z - m.z);
      if (m.atkCd <= 0) { this.basicAttack(m, target); m.atkCd = 1 / m.atkSpeed; }
    }
  }

  private resetBoss(m: Monster) {
    // Wipe or everyone left: reset encounter, despawn adds.
    for (const e of [...this.ents.values()]) {
      if (e instanceof Monster && e.campId === -3) this.remove(e);
      if (e instanceof Telegraph) this.remove(e);
    }
    this.resetMonster(m);
    m.x = m.spawnX; m.z = m.spawnZ;
  }

  private bossAbilities(m: Monster, target: Unit, now: number, dt: number) {
    const cds = m.abilityCds;
    for (const k in cds) cds[k] -= dt;
    const frac = m.hp / m.mhp;
    // Phase transitions summon adds.
    const phase = frac < 0.33 ? 2 : frac < 0.66 ? 1 : 0;
    if (phase > m.phase) {
      m.phase = phase;
      for (let i = 0; i < 2 + phase; i++) {
        const a = this.rng() * Math.PI * 2;
        const add = this.spawnMonster(MONSTERS.ember_whelp, m.level - 2, m.x + Math.cos(a) * 6, m.z + Math.sin(a) * 6, -3);
        add.noRespawn = true;
        add.threat.set(target.id, 1);
      }
      this.fx.push({ k: 'boom', x: m.x, z: m.z, r: 7, color: '#ff3300' });
      for (const p of this.players) p.session.toast(`${m.name} calls its brood!`, 'bad');
    }
    if (!m.enraged && m.engagedAt && now - m.engagedAt > 240) {
      m.enraged = true;
      for (const p of this.players) p.session.toast(`${m.name} becomes ENRAGED!`, 'bad');
    }
    const dmgOf = (mult: number) => roll(m.dmg, this.rng) * mult;
    // Flame breath: line of fire toward current target.
    if (cds.breath <= 0) {
      cds.breath = 9;
      const d = dist(m, target) || 1;
      const nx = (target.x - m.x) / d, nz = (target.z - m.z) / d;
      m.addBuff({ key: 'channel', until: now + 1.4, root: true });
      for (let i = 1; i <= 4; i++) {
        const x = m.x + nx * (i * 3.5 + 1), z = m.z + nz * (i * 3.5 + 1);
        this.add(new Telegraph(x, z, 3, 1.4, 'breath', true, () => this.bossBlast(m, x, z, 3, dmgOf(1.6), '#ff5a1f')));
      }
      return;
    }
    // Meteor rain on every player.
    if (cds.rain <= 0) {
      cds.rain = phase >= 1 ? 11 : 15;
      for (const p of this.players) {
        if (p.dead) continue;
        this.add(new Telegraph(p.x, p.z, 3.2, 1.7, 'rain', true, () => this.bossBlast(m, p.x, p.z, 3.2, dmgOf(1.4), '#ff8c1a')));
      }
      return;
    }
    // Inferno pulse (phase 2+): get away from the boss.
    if (phase >= 2 && cds.pulse <= 0) {
      cds.pulse = 13;
      m.addBuff({ key: 'channel', until: now + 2.2, root: true });
      this.add(new Telegraph(m.x, m.z, 9, 2.2, 'pulse', true, () => this.bossBlast(m, m.x, m.z, 9, dmgOf(2.5), '#ff2200')));
    }
  }

  private bossBlast(m: Monster, x: number, z: number, r: number, dmg: number, color: string) {
    if (m.dead) return;
    this.fx.push({ k: 'boom', x, z, r, color });
    for (const u of this.unitsNear(x, z, r + 1)) {
      if (this.hostile(m, u) && dist2(u.x, u.z, x, z) <= (r + u.radius) ** 2) this.applyDamage(u, m, dmg, false);
    }
  }

  // ------------------------------------------------------------------ pets
  private tickPet(pet: Pet, dt: number, now: number) {
    pet.atkCd = Math.max(0, pet.atkCd - dt);
    const owner = pet.owner;
    if (now >= pet.expires || owner.dead || !this.players.has(owner)) { this.remove(pet); return; }
    if (pet.dead || pet.stunned) return;
    // Choose target: owner's target, else something attacking owner/pet, nearby.
    let target = this.unit(owner.targetId);
    if (!target || !this.hostile(pet, target)) {
      target = null;
      let best = 64;
      for (const u of this.unitsNear(owner.x, owner.z, 9)) {
        if (!(u instanceof Monster) || !this.hostile(pet, u)) continue;
        if (!u.threat.size) continue; // only engage monsters already in combat
        const d = dist2(u.x, u.z, pet.x, pet.z);
        if (d < best) { best = d; target = u; }
      }
    }
    if (target && dist(target, owner) < 16) {
      const reach = pet.atkRange + target.radius + pet.radius;
      if (dist(pet, target) > reach) this.moveToward(pet, target.x, target.z, dt, reach * 0.85);
      else {
        pet.moving = false;
        pet.f = Math.atan2(target.x - pet.x, target.z - pet.z);
        if (pet.atkCd <= 0) { this.basicAttack(pet, target); pet.atkCd = 1 / pet.atkSpeed; }
      }
      return;
    }
    if (dist(pet, owner) > 3) this.moveToward(pet, owner.x, owner.z, dt * (dist(pet, owner) > 10 ? 1.6 : 1), 2.2);
    else pet.moving = false;
    if (dist(pet, owner) > 30) { pet.x = owner.x + 1; pet.z = owner.z + 1; }
  }

  // ------------------------------------------------------------------ networking
  private snapOf(e: AnyEnt): EntSnap {
    if (e instanceof Unit) {
      let s = 0;
      if (e.dead) s |= ST.DEAD;
      if (e.stunned) s |= ST.STUN;
      if (e.buffs.some(b => b.slow)) s |= ST.SLOW;
      if (e.stealthed) s |= ST.STEALTH;
      if (e.buffs.some(b => b.dmgTaken && b.dmgTaken < 1)) s |= ST.SHIELD;
      if (e.buffs.some(b => b.dmgMult && b.dmgMult > 1)) s |= ST.EMPOWER;
      if (e instanceof Player && e.frozen) s |= ST.ROOT;
      if (e instanceof Monster && e.def.elite) s |= ST.ELITE;
      if (e instanceof Monster && e.def.boss) s |= ST.BOSS;
      if (e instanceof Player && (this.def.pvp)) s |= ST.PVP;
      const snap: EntSnap = {
        id: e.id, k: e.kind, x: r2(e.x), z: r2(e.z), f: r2(e.f), c: e.type, n: e.name,
        hp: Math.ceil(e.hp), mhp: e.mhp, lv: e.level, s, a: e.anim, m: e.moving ? 1 : undefined,
      };
      if (e instanceof Player) {
        snap.tm = e.team || undefined;
        if (e.session.guildTag) snap.g = e.session.guildTag;
      }
      if (e instanceof Pet) snap.tm = e.owner.id;
      return snap;
    }
    if (e instanceof Projectile) return { id: e.id, k: 'pr', x: r2(e.x), z: r2(e.z), f: r2(Math.atan2(e.vx, e.vz)), c: e.visual };
    if (e instanceof Telegraph) return { id: e.id, k: 'tg', x: r2(e.x), z: r2(e.z), f: 0, r: e.r, p: r2(Math.min(1, e.elapsed / e.delay)), c: e.visual };
    if (e instanceof Loot) return { id: e.id, k: 'l', x: r2(e.x), z: r2(e.z), f: 0, c: e.item.rarity, n: e.item.slot === 'potion' ? `${e.item.name}` : e.item.name };
    if (e instanceof Portal) return { id: e.id, k: 'po', x: e.x, z: e.z, f: 0, c: e.to, n: e.label };
    const n = e as Npc;
    return { id: n.id, k: 'npc', x: n.x, z: n.z, f: 0, c: n.role, n: n.name };
  }

  broadcast(tick: number) {
    const snaps = new Map<AnyEnt, EntSnap>();
    for (const e of this.ents.values()) snaps.set(e, this.snapOf(e));
    const fx = this.fx;
    this.fx = [];
    for (const p of this.players) {
      const ents: EntSnap[] = [];
      for (const [e, s] of snaps) {
        const far = dist2(s.x, s.z, p.x, p.z) > INTEREST * INTEREST;
        if (far && !(e instanceof Portal || e instanceof Npc || (e instanceof Monster && e.def.boss) || (e instanceof Player && this.host.sameParty(p, e)))) continue;
        if (e instanceof Unit && e !== p && e.stealthed && this.ownerOf(e) && !this.friendly(p, e)) continue;
        if (e instanceof Loot && e.owners && !e.owners.has(p.id) && this.time < e.freeAt) continue;
        ents.push(s);
      }
      const me: SelfState = {
        mp: Math.floor(p.mp), mmp: p.mmp,
        cds: p.cds.map(r2), cdMax: p.cdMax.map(r2), gcd: r2(p.gcd), potCd: r2(p.potCd),
        target: p.targetId ?? undefined,
      };
      const myFx = fx.filter(f => {
        if ('id' in f) { const e = this.ents.get(f.id); return !e || dist2((e as Unit).x, (e as Unit).z, p.x, p.z) < INTEREST * INTEREST; }
        return dist2(f.x, f.z, p.x, p.z) < INTEREST * INTEREST;
      });
      p.session.send({ t: 'snap', tick, ents, me, fx: myFx.length ? myFx : undefined });
    }
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100;
