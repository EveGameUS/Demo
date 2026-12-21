// Wire protocol: JSON messages over a single WebSocket.
import type {
  ArenaInfo, ArenaMode, CharSummary, CharacterData, ClassId, DerivedStats, GuildInfo, PartyInfo, Stat, TourneyInfo, Slot,
} from './types';

export const PROTOCOL_VERSION = 1;
export const TICK_RATE = 20;

/** Entity kinds in snapshots. */
export type EntKind =
  | 'p'   // player
  | 'm'   // monster
  | 'pet' // summoned companion
  | 'pr'  // projectile
  | 'tg'  // telegraph (ground warning / delayed AoE)
  | 'l'   // loot on the ground
  | 'po'  // portal
  | 'npc';

/** Status bit flags. */
export const ST = {
  DEAD: 1,
  STUN: 2,
  SLOW: 4,
  STEALTH: 8,
  SHIELD: 16,
  ROOT: 32,
  EMPOWER: 64,
  ELITE: 128,
  BOSS: 256,
  PVP: 512,
} as const;

/** Compact entity snapshot. */
export interface EntSnap {
  id: number;
  k: EntKind;
  x: number;
  z: number;
  f: number; // facing radians
  c?: string; // class id / monster type / skill id / item rarity / portal target
  n?: string; // display name
  g?: string; // guild tag
  hp?: number;
  mhp?: number;
  lv?: number;
  tm?: number; // team id (for friend/foe colouring)
  s?: number; // status flags
  r?: number; // radius (telegraph / aoe)
  p?: number; // progress 0..1 (telegraph fill)
  a?: number; // attack animation counter
  m?: number; // moving flag (1)
}

export type FxEvent =
  | { k: 'dmg'; id: number; v: number; crit?: boolean; src?: number }
  | { k: 'heal'; id: number; v: number }
  | { k: 'cast'; id: number; skill: string; x: number; z: number }
  | { k: 'boom'; x: number; z: number; r: number; color: string }
  | { k: 'die'; id: number }
  | { k: 'lvl'; id: number; lv: number }
  | { k: 'miss'; id: number };

export interface SelfState {
  mp: number;
  mmp: number;
  cds: number[]; // remaining cooldown seconds per skill slot
  cdMax: number[];
  gcd: number;
  potCd: number;
  target?: number;
}

// ---------------- Client -> Server ----------------
export type ChatChannel = 'say' | 'world' | 'party' | 'guild' | 'whisper' | 'system';

export type C2S =
  | { t: 'hello'; v: number }
  | { t: 'register'; user: string; pass: string }
  | { t: 'login'; user: string; pass: string }
  | { t: 'createChar'; name: string; cls: ClassId }
  | { t: 'deleteChar'; id: string }
  | { t: 'selectChar'; id: string }
  | { t: 'logoutChar' }
  | { t: 'move'; x: number; z: number }
  | { t: 'moveDir'; dx: number; dz: number }
  | { t: 'stop' }
  | { t: 'attack'; id: number }
  | { t: 'cast'; slot: number; x: number; z: number; id?: number }
  | { t: 'potion' }
  | { t: 'pickup'; id: number }
  | { t: 'equip'; idx: number }
  | { t: 'unequip'; slot: Slot }
  | { t: 'sell'; idx: number }
  | { t: 'buy'; what: 'potion' }
  | { t: 'alloc'; stat: Stat }
  | { t: 'respawn' }
  | { t: 'chat'; ch: ChatChannel; text: string; to?: string }
  | { t: 'party'; op: 'invite' | 'accept' | 'decline' | 'leave' | 'kick' | 'promote'; name?: string }
  | { t: 'guild'; op: 'create' | 'invite' | 'accept' | 'decline' | 'leave' | 'kick' | 'promote' | 'demote' | 'motd' | 'info'; name?: string; tag?: string; text?: string }
  | { t: 'arena'; op: 'queue' | 'leave' | 'info'; mode?: ArenaMode }
  | { t: 'tourney'; op: 'join' | 'leave' | 'info' }
  | { t: 'raid'; op: 'enter' }
  | { t: 'ping'; ts: number };

// ---------------- Server -> Client ----------------
export interface ZoneInfo {
  id: string; // instance id
  def: string; // zone definition id
  name: string;
  w: number;
  h: number;
  seed: number;
  pvp: boolean;
  safe: boolean;
  theme: string;
}

export type S2C =
  | { t: 'welcome'; v: number }
  | { t: 'err'; msg: string }
  | { t: 'auth'; user: string; chars: CharSummary[] }
  | { t: 'chars'; chars: CharSummary[] }
  | { t: 'enter'; you: number; zone: ZoneInfo; char: CharacterData; stats: DerivedStats }
  | { t: 'snap'; tick: number; ents: EntSnap[]; me: SelfState; fx?: FxEvent[] }
  | { t: 'char'; char: CharacterData; stats: DerivedStats }
  | { t: 'chat'; ch: ChatChannel; from: string; text: string; to?: string }
  | { t: 'party'; party: PartyInfo | null }
  | { t: 'partyInvite'; from: string }
  | { t: 'guild'; guild: GuildInfo | null }
  | { t: 'guildInvite'; from: string; guild: string }
  | { t: 'arena'; info: ArenaInfo }
  | { t: 'match'; state: 'countdown' | 'fight' | 'end'; secs?: number; result?: 'win' | 'loss' | 'draw'; ratingDelta?: number; tourney?: boolean }
  | { t: 'tourney'; info: TourneyInfo }
  | { t: 'toast'; text: string; kind?: 'info' | 'good' | 'bad' | 'loot' }
  | { t: 'pong'; ts: number };
