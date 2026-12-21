import { describe, expect, it } from 'vitest';
import {
  CLASSES, CLASS_IDS, SKILLS, MONSTERS, ZONES, armorFactor, computeStats, eloDelta, grantXp, makeItem, mulberry32,
  newCharacter, rollLoot, xpToNext, zoneObstacles, canEquip, validateName, ITEM_BASES,
} from '../src';

const rng = mulberry32(42);

describe('progression', () => {
  it('levels up and grants stat points', () => {
    const c = newCharacter('c1', 'a1', 'Tester', 'arcanist', rng);
    const gained = grantXp(c, xpToNext(1) + xpToNext(2) + 5);
    expect(gained).toBe(2);
    expect(c.level).toBe(3);
    expect(c.unspent).toBe(10);
    expect(c.xp).toBe(5);
  });
  it('xp curve is increasing', () => {
    for (let l = 1; l < 29; l++) expect(xpToNext(l + 1)).toBeGreaterThan(xpToNext(l));
  });
});

describe('stats', () => {
  it('every class has 4 valid skills and sane stats', () => {
    for (const id of CLASS_IDS) {
      const c = newCharacter('c', 'a', 'Abc', id, rng);
      const s = computeStats(c);
      expect(s.maxHp).toBeGreaterThan(50);
      expect(s.dmgMax).toBeGreaterThanOrEqual(s.dmgMin);
      for (const sk of CLASSES[id].skills) expect(SKILLS[sk]).toBeDefined();
    }
  });
  it('gear and allocated points increase stats', () => {
    const c = newCharacter('c', 'a', 'Abc', 'vanguard', rng);
    const before = computeStats(c);
    c.stats.vit += 5;
    c.equipment.chest = makeItem('scale_mail', 10, 'rare', rng);
    const after = computeStats(c);
    expect(after.maxHp).toBeGreaterThan(before.maxHp);
    expect(after.armor).toBeGreaterThan(before.armor);
  });
  it('armor reduces damage but never fully', () => {
    expect(armorFactor(0, 1)).toBe(1);
    expect(armorFactor(1000, 1)).toBeGreaterThan(0);
    expect(armorFactor(100, 1)).toBeLessThan(armorFactor(50, 1));
  });
});

describe('loot', () => {
  it('rarity determines affix count', () => {
    const r = mulberry32(7);
    for (let i = 0; i < 50; i++) {
      const it = makeItem('iron_helm', 10, 'rare', r);
      expect(it.affixes.length).toBeGreaterThanOrEqual(3);
      expect(new Set(it.affixes.map(a => a.stat)).size).toBe(it.affixes.length);
    }
    expect(makeItem('iron_helm', 5, 'common', r).affixes).toHaveLength(0);
  });
  it('bosses always drop rare or better', () => {
    const r = mulberry32(9);
    for (let i = 0; i < 100; i++) {
      const it = rollLoot(16, r, { boss: true })!;
      expect(['rare', 'legendary']).toContain(it.rarity);
    }
  });
  it('class-restricted weapons', () => {
    const c = newCharacter('c', 'a', 'Abc', 'arcanist', rng);
    const axe = makeItem('iron_axe', 1, 'common', rng);
    expect(canEquip(c, axe)).toMatch(/Vanguard/);
    expect(canEquip(c, makeItem('oak_staff', 1, 'common', rng))).toBeNull();
    expect(canEquip(c, makeItem('oak_staff', 20, 'common', rng))).toMatch(/level/);
  });
  it('every item base and monster is well formed', () => {
    for (const b of ITEM_BASES) expect(b.dmg || b.armor || ['ring', 'amulet'].includes(b.slot)).toBeTruthy();
    for (const m of Object.values(MONSTERS)) expect(m.dmg[1]).toBeGreaterThanOrEqual(m.dmg[0]);
  });
});

describe('world', () => {
  it('obstacle generation is deterministic and keeps spawn/portals clear', () => {
    for (const z of Object.values(ZONES)) {
      const a = zoneObstacles(z), b = zoneObstacles(z);
      expect(a).toEqual(b);
      for (const o of a) {
        expect((o.x - z.spawn.x) ** 2 + (o.z - z.spawn.z) ** 2).toBeGreaterThan(9);
        for (const p of z.portals) expect((o.x - p.x) ** 2 + (o.z - p.z) ** 2).toBeGreaterThan(9);
      }
      for (const p of z.portals) expect(ZONES[p.to]).toBeDefined();
      for (const c of z.camps) expect(MONSTERS[c.type]).toBeDefined();
    }
  });
  it('validates names', () => {
    expect(validateName('Aria')).toBeNull();
    expect(validateName('ab')).not.toBeNull();
    expect(validateName('1abc')).not.toBeNull();
    expect(validateName('bad name')).not.toBeNull();
  });
});

describe('rating', () => {
  it('elo is zero-sum and favours upsets', () => {
    expect(eloDelta(1500, 1500, 1)).toBe(16);
    expect(eloDelta(1400, 1600, 1)).toBeGreaterThan(eloDelta(1600, 1400, 1));
  });
});
