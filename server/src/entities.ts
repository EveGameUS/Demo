import type { CharacterData, DerivedStats, EntKind, Item, MonsterDef, SkillEffect } from '@mb/shared';
import type { Session } from './session';
import type { Zone } from './zone';

let nextId = 1;
export const allocId = () => nextId++;

export interface Buff {
  key: string;
  until: number;
  dmgMult?: number;
  dmgTaken?: number;
  speedMult?: number;
  armorAdd?: number;
  stealth?: boolean;
  nextCrit?: boolean;
  stun?: boolean;
  root?: boolean;
  slow?: number;
  dot?: { perTick: number; srcId: number; next: number };
  hot?: { perTick: number; next: number };
}

export abstract class Unit {
  readonly id = allocId();
  abstract readonly kind: 'p' | 'm' | 'pet';
  x = 0; z = 0; f = 0;
  radius = 0.6;
  name = '';
  type = '';
  level = 1;
  hp = 1; mhp = 1;
  mp = 0; mmp = 0;
  dead = false;
  buffs: Buff[] = [];
  atkCd = 0;
  anim = 0;
  moving = false;
  // movement intent
  dest: { x: number; z: number } | null = null;
  dir: { x: number; z: number } | null = null;
  targetId: number | null = null;
  // combat stats
  dmg: [number, number] = [1, 2];
  armor = 0;
  crit = 0.05;
  atkSpeed = 1;
  atkRange = 2;
  speed = 5;
  lifeSteal = 0;
  ranged = false;
  projSpeed = 20;
  lastCombat = 0;

  hasBuff(pred: (b: Buff) => boolean) { return this.buffs.some(pred); }
  get stunned() { return this.buffs.some(b => b.stun); }
  get rooted() { return this.buffs.some(b => b.root || b.stun); }
  get stealthed() { return this.buffs.some(b => b.stealth); }
  get dmgMult() { return this.buffs.reduce((m, b) => m * (b.dmgMult ?? 1), 1); }
  get dmgTakenMult() { return this.buffs.reduce((m, b) => m * (b.dmgTaken ?? 1), 1); }
  get armorTotal() { return this.armor + this.buffs.reduce((s, b) => s + (b.armorAdd ?? 0), 0); }
  get moveSpeed() {
    let s = this.speed;
    for (const b of this.buffs) {
      if (b.speedMult) s *= b.speedMult;
      if (b.slow) s *= 1 - b.slow;
    }
    return s;
  }
  addBuff(b: Buff) {
    this.buffs = this.buffs.filter(x => x.key !== b.key);
    this.buffs.push(b);
  }
  removeBuff(key: string) { this.buffs = this.buffs.filter(x => x.key !== key); }
}

export class Player extends Unit {
  readonly kind = 'p' as const;
  stats!: DerivedStats;
  cds = [0, 0, 0, 0];
  cdMax = [0, 0, 0, 0];
  gcd = 0;
  potCd = 0;
  pickupId: number | null = null;
  dash: { x: number; z: number; speed: number; skill: string } | null = null;
  team = 0; // arena team (0 = none)
  frozen = false; // arena countdown
  diedAt = 0;
  zone: Zone | null = null;
  get zoneName() { return this.zone?.def.name ?? 'Offline'; }
  constructor(public session: Session, public char: CharacterData) {
    super();
    this.name = char.name;
    this.type = char.cls;
  }
}

export class Monster extends Unit {
  readonly kind = 'm' as const;
  threat = new Map<number, number>();
  returning = false;
  respawnAt = 0;
  wanderAt = 0;
  slamCd = 4;
  tauntBy: { id: number; until: number } | null = null;
  // boss state
  phase = 0;
  abilityCds: Record<string, number> = {};
  engagedAt = 0;
  enraged = false;
  campId = -1;
  noRespawn = false;
  constructor(public def: MonsterDef, public spawnX: number, public spawnZ: number) {
    super();
    this.name = def.name;
    this.type = def.id;
  }
}

export class Pet extends Unit {
  readonly kind = 'pet' as const;
  constructor(public owner: Player, public expires: number) {
    super();
  }
}

export interface DamageInfo { effect?: SkillEffect; skill?: string; noCrit?: boolean; dotMult?: number }

export class Projectile {
  readonly id = allocId();
  readonly kind = 'pr' as const;
  traveled = 0;
  hit = new Set<number>();
  constructor(
    public ownerId: number,
    public x: number, public z: number,
    public vx: number, public vz: number,
    public range: number,
    public radius: number,
    public visual: string,
    public damage: number,
    public crit: boolean,
    public info: DamageInfo = {},
  ) {}
}

export class Telegraph {
  readonly id = allocId();
  readonly kind = 'tg' as const;
  elapsed = 0;
  constructor(
    public x: number, public z: number, public r: number,
    public delay: number,
    public visual: string,
    public hostileToPlayers: boolean,
    public fire: () => void,
  ) {}
}

export class Loot {
  readonly id = allocId();
  readonly kind = 'l' as const;
  constructor(public x: number, public z: number, public item: Item, public owners: Set<number> | null, public freeAt: number, public expires: number) {}
}

export class Portal {
  readonly id = allocId();
  readonly kind = 'po' as const;
  constructor(public x: number, public z: number, public to: string, public tx: number, public tz: number, public label: string) {}
}

export class Npc {
  readonly id = allocId();
  readonly kind = 'npc' as const;
  constructor(public x: number, public z: number, public name: string, public role: string) {}
}

export type AnyEnt = Unit | Projectile | Telegraph | Loot | Portal | Npc;
export type Kind = EntKind;
