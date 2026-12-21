// Game rules: progression, derived stats, combat math, loot generation, rating.
import { CLASSES } from './data/classes';
import { AFFIXES, ITEM_BASES, LEGENDARY_NAMES, PREFIXES, RARITY_INFO, SUFFIXES } from './data/items';
import { pick, randInt, weighted, type Rng } from './rng';
import type { AffixStat, CharacterData, ClassId, DerivedStats, Item, Rarity, Slot } from './types';
import { INVENTORY_SIZE, SLOTS } from './types';

export const MAX_LEVEL = 30;
export const STAT_POINTS_PER_LEVEL = 5;

/** XP required to advance from `level` to `level + 1`. */
export function xpToNext(level: number): number {
  if (level >= MAX_LEVEL) return Infinity;
  return Math.round(80 * Math.pow(level, 1.6) + 40 * level);
}

/** Applies XP, returning the number of levels gained. */
export function grantXp(char: CharacterData, amount: number): number {
  if (char.level >= MAX_LEVEL) return 0;
  char.xp += Math.max(0, Math.round(amount));
  let gained = 0;
  while (char.level < MAX_LEVEL && char.xp >= xpToNext(char.level)) {
    char.xp -= xpToNext(char.level);
    char.level++;
    char.unspent += STAT_POINTS_PER_LEVEL;
    gained++;
  }
  if (char.level >= MAX_LEVEL) char.xp = 0;
  return gained;
}

/** XP penalty/bonus based on level difference (discourages farming grey mobs). */
export function xpLevelFactor(playerLevel: number, monsterLevel: number): number {
  const d = monsterLevel - playerLevel;
  if (d >= 0) return Math.min(1.5, 1 + d * 0.1);
  return Math.max(0.1, 1 + d * 0.15);
}

export function sumAffixes(char: CharacterData): Record<AffixStat, number> {
  const s: Record<AffixStat, number> = {
    str: 0, int: 0, agi: 0, vit: 0, dmgPct: 0, armor: 0, crit: 0, hp: 0, mana: 0, moveSpeed: 0, lifeSteal: 0, cdr: 0, atkSpeed: 0,
  };
  for (const slot of SLOTS) {
    const it = char.equipment[slot];
    if (!it) continue;
    for (const a of it.affixes) s[a.stat] += a.value;
  }
  return s;
}

export function computeStats(char: CharacterData): DerivedStats {
  const cls = CLASSES[char.cls];
  const aff = sumAffixes(char);
  const lv = char.level - 1;
  const str = cls.base.str + cls.growth.str * lv + char.stats.str + aff.str;
  const int = cls.base.int + cls.growth.int * lv + char.stats.int + aff.int;
  const agi = cls.base.agi + cls.growth.agi * lv + char.stats.agi + aff.agi;
  const vit = cls.base.vit + cls.growth.vit * lv + char.stats.vit + aff.vit;

  let armor = aff.armor + agi * 0.5;
  let wMin = cls.weapon[0];
  let wMax = cls.weapon[1];
  for (const slot of SLOTS) {
    const it = char.equipment[slot];
    if (!it) continue;
    if (it.armor) armor += it.armor;
    if (slot === 'weapon' && it.dmg) { wMin = it.dmg[0]; wMax = it.dmg[1]; }
  }
  const primary = cls.primary === 'str' ? str : cls.primary === 'int' ? int : agi;
  const dmgMult = (1 + primary * 0.025) * (1 + aff.dmgPct / 100);
  return {
    str, int, agi, vit,
    maxHp: Math.round(cls.baseHp + vit * 9 + char.level * 6 + aff.hp),
    maxMp: Math.round(cls.baseMp + int * 4 + char.level * 3 + aff.mana),
    hpRegen: 0.5 + vit * 0.05,
    mpRegen: 1.5 + int * 0.08,
    dmgMin: Math.max(1, Math.round(wMin * dmgMult)),
    dmgMax: Math.max(1, Math.round(wMax * dmgMult)),
    spellPower: 1 + int * 0.03,
    armor: Math.round(armor),
    crit: Math.min(0.75, 0.05 + agi * 0.002 + aff.crit / 100),
    atkSpeed: cls.atkSpeed * (1 + agi * 0.004 + aff.atkSpeed / 100),
    atkRange: cls.atkRange,
    moveSpeed: 6 * (1 + aff.moveSpeed / 100),
    lifeSteal: Math.min(0.3, aff.lifeSteal / 100),
    cdr: Math.min(0.4, aff.cdr / 100),
  };
}

/** Fraction of damage that passes through armor. */
export function armorFactor(armor: number, attackerLevel: number): number {
  return 1 - armor / (armor + 60 + 12 * attackerLevel);
}

export function newCharacter(id: string, accountId: string, name: string, cls: ClassId, rng: Rng): CharacterData {
  const inv: (Item | null)[] = new Array(INVENTORY_SIZE).fill(null);
  const char: CharacterData = {
    id, accountId, name, cls,
    level: 1, xp: 0, gold: 25,
    stats: { str: 0, int: 0, agi: 0, vit: 0 },
    unspent: 0,
    equipment: {},
    inventory: inv,
    rating: 1500, honor: 0, pvpKills: 0, arenaWins: 0, arenaLosses: 0,
    titles: [], raidClears: 0,
    zone: 'town', x: 32, z: 39,
    createdAt: Date.now(),
  };
  // Starter weapon and potions
  const wbase = ITEM_BASES.find(b => b.slot === 'weapon' && b.minLevel === 1 && b.classes?.includes(cls))!;
  char.equipment.weapon = makeItem(wbase.id, 1, 'common', rng);
  char.inventory[0] = makePotion(3);
  return char;
}

let itemCounter = 0;
export function itemId(rng: Rng): string {
  itemCounter = (itemCounter + 1) % 1e6;
  return Date.now().toString(36) + Math.floor(rng() * 1e9).toString(36) + itemCounter.toString(36);
}

export function makePotion(qty = 1): Item {
  return { id: 'potion', base: 'potion', name: 'Healing Draught', slot: 'potion', rarity: 'common', level: 1, affixes: [], value: 5, qty };
}

export function makeItem(baseId: string, level: number, rarity: Rarity, rng: Rng): Item {
  const base = ITEM_BASES.find(b => b.id === baseId)!;
  const scale = 1 + (level - 1) * 0.12;
  const it: Item = {
    id: itemId(rng),
    base: base.id,
    name: base.name,
    slot: base.slot,
    rarity,
    level,
    affixes: [],
    value: 0,
  };
  const rarityBoost = rarity === 'legendary' ? 1.35 : rarity === 'rare' ? 1.15 : 1;
  if (base.dmg) it.dmg = [Math.round(base.dmg[0] * scale * rarityBoost), Math.round(base.dmg[1] * scale * rarityBoost)];
  if (base.armor) it.armor = Math.round(base.armor * scale * rarityBoost);
  const [amin, amax] = RARITY_INFO[rarity].affixes;
  const n = randInt(rng, amin, amax);
  const pool = AFFIXES.filter(a => !a.slots || a.slots.includes(base.slot));
  const used = new Set<AffixStat>();
  for (let i = 0; i < n && used.size < pool.length; i++) {
    let a = pick(rng, pool);
    while (used.has(a.stat)) a = pick(rng, pool);
    used.add(a.stat);
    const mult = rarity === 'legendary' ? 1.5 : 1;
    const value = Math.round((randInt(rng, a.min, a.max) + a.perLevel * level) * mult);
    it.affixes.push({ stat: a.stat, value: Math.max(1, value) });
  }
  if (rarity === 'magic') {
    it.name = rng() < 0.5 ? `${pick(rng, PREFIXES)} ${base.name}` : `${base.name} ${pick(rng, SUFFIXES)}`;
  } else if (rarity === 'rare') {
    it.name = `${pick(rng, PREFIXES)} ${base.name} ${pick(rng, SUFFIXES)}`;
  } else if (rarity === 'legendary') {
    it.name = pick(rng, LEGENDARY_NAMES[base.slot] ?? [base.name]);
  }
  it.value = Math.round((8 + level * 3) * RARITY_INFO[rarity].valueMult);
  return it;
}

/** Rolls an item drop for a monster kill. `magicFind` boosts rarity. */
export function rollLoot(level: number, rng: Rng, opts: { elite?: boolean; boss?: boolean; cls?: ClassId } = {}): Item | null {
  const dropChance = opts.boss ? 1 : opts.elite ? 0.9 : 0.22;
  if (rng() > dropChance) return null;
  if (!opts.boss && !opts.elite && rng() < 0.3) return makePotion(1);
  const rarity = weighted<Rarity>(rng, opts.boss
    ? [['rare', 55], ['legendary', 45]]
    : opts.elite
      ? [['magic', 50], ['rare', 40], ['legendary', 10]]
      : [['common', 52], ['magic', 36], ['rare', 11], ['legendary', 1]]);
  const candidates = ITEM_BASES.filter(b => b.minLevel <= level);
  // Bias weapons toward the killer's class half the time.
  let base = pick(rng, candidates);
  if (base.slot === 'weapon' && opts.cls && rng() < 0.6) {
    const own = candidates.filter(b => b.slot === 'weapon' && b.classes?.includes(opts.cls!));
    if (own.length) base = pick(rng, own);
  }
  const ilvl = Math.max(1, level + randInt(rng, -1, 1));
  return makeItem(base.id, ilvl, rarity, rng);
}

/** Elo update. Returns rating delta for side A (B gets the negative). score: 1 win, 0 loss, 0.5 draw. */
export function eloDelta(ra: number, rb: number, score: number, k = 32): number {
  const expected = 1 / (1 + Math.pow(10, (rb - ra) / 400));
  return Math.round(k * (score - expected));
}

export function canEquip(char: CharacterData, item: Item): string | null {
  if (item.slot === 'potion') return 'Cannot equip that.';
  if (item.level > char.level + 2) return `Requires level ${item.level - 2}.`;
  if (item.slot === 'weapon') {
    const base = ITEM_BASES.find(b => b.id === item.base);
    if (base?.classes && !base.classes.includes(char.cls)) return `Only ${base.classes.map(c => CLASSES[c].name).join(', ')} can wield this.`;
  }
  return null;
}

export function validateName(name: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9]{2,15}$/.test(name)) return 'Names must be 3-16 letters/digits and start with a letter.';
  return null;
}

export function validateGuildTag(tag: string): string | null {
  if (!/^[A-Za-z0-9]{2,5}$/.test(tag)) return 'Guild tags must be 2-5 letters/digits.';
  return null;
}

export function itemTooltipLines(it: Item): string[] {
  const lines: string[] = [];
  if (it.dmg) lines.push(`Damage: ${it.dmg[0]}-${it.dmg[1]}`);
  if (it.armor) lines.push(`Armor: ${it.armor}`);
  for (const a of it.affixes) {
    const def = AFFIXES.find(d => d.stat === a.stat)!;
    lines.push(`+${a.value}${def.pct ? '%' : ''} ${def.label}`);
  }
  return lines;
}

export const SLOT_LABEL: Record<Slot, string> = {
  weapon: 'Weapon', helm: 'Helm', chest: 'Chest', gloves: 'Gloves', boots: 'Boots', ring: 'Ring', amulet: 'Amulet',
};
