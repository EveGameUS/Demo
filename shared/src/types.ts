// Core domain types shared by client and server.

export type ClassId = 'arcanist' | 'beastcaller' | 'vanguard' | 'shadowstalker';
export type Stat = 'str' | 'int' | 'agi' | 'vit';
export type Rarity = 'common' | 'magic' | 'rare' | 'legendary';
export type Slot = 'weapon' | 'helm' | 'chest' | 'gloves' | 'boots' | 'ring' | 'amulet';
export const SLOTS: Slot[] = ['weapon', 'helm', 'chest', 'gloves', 'boots', 'ring', 'amulet'];

export type AffixStat =
  | 'str' | 'int' | 'agi' | 'vit'
  | 'dmgPct' | 'armor' | 'crit' | 'hp' | 'mana'
  | 'moveSpeed' | 'lifeSteal' | 'cdr' | 'atkSpeed';

export interface Affix { stat: AffixStat; value: number }

export interface Item {
  id: string;
  base: string;
  name: string;
  slot: Slot | 'potion';
  rarity: Rarity;
  level: number;
  affixes: Affix[];
  dmg?: [number, number];
  armor?: number;
  value: number;
  qty?: number;
}

export const INVENTORY_SIZE = 24;

export interface CharacterData {
  id: string;
  accountId: string;
  name: string;
  cls: ClassId;
  level: number;
  xp: number;
  gold: number;
  stats: Record<Stat, number>; // points allocated by the player (on top of class base)
  unspent: number;
  equipment: Partial<Record<Slot, Item>>;
  inventory: (Item | null)[];
  guildId?: string;
  rating: number; // arena rating (Elo)
  honor: number;
  pvpKills: number;
  arenaWins: number;
  arenaLosses: number;
  titles: string[];
  raidClears: number;
  zone: string;
  x: number;
  z: number;
  createdAt: number;
}

export interface CharSummary { id: string; name: string; cls: ClassId; level: number }

/** Derived combat stats (computed from class, level, allocated stats and gear). */
export interface DerivedStats {
  str: number; int: number; agi: number; vit: number;
  maxHp: number; maxMp: number;
  hpRegen: number; mpRegen: number;
  dmgMin: number; dmgMax: number;
  spellPower: number;
  armor: number;
  crit: number; // 0..1
  atkSpeed: number; // attacks per second
  atkRange: number;
  moveSpeed: number; // units per second
  lifeSteal: number; // 0..1
  cdr: number; // 0..0.4
}

export interface GuildInfo {
  id: string;
  name: string;
  tag: string;
  leaderId: string;
  officers: string[];
  members: { id: string; name: string; cls: ClassId; level: number; online: boolean; rank: 'leader' | 'officer' | 'member' }[];
  motd: string;
  createdAt: number;
}

export interface PartyInfo {
  leader: string;
  members: { name: string; cls: ClassId; level: number; hp: number; mhp: number; zone: string; online: boolean }[];
}

export type ArenaMode = '1v1' | '2v2';

export interface ArenaInfo {
  state: 'idle' | 'queued' | 'match';
  mode?: ArenaMode;
  queuedFor?: number; // seconds
  rating: number;
  wins: number;
  losses: number;
  ladder: { name: string; rating: number; wins: number; losses: number }[];
}

export interface TourneyInfo {
  state: 'idle' | 'signup' | 'running' | 'finished';
  name: string;
  startsIn?: number; // seconds until signup closes
  nextIn?: number; // seconds until next signup opens (idle)
  entrants: string[];
  rounds: { a: string; b: string | null; winner: string | null }[][];
  champion?: string;
  joined: boolean;
}
