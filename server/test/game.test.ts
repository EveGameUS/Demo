import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZONES, xpToNext } from '@mb/shared';
import { Bot, World } from './harness';
import { Store } from '../src/store';
import { Monster } from '../src/entities';

let world: World;
beforeEach(async () => { world = new World({ tourney: { interval: 99999, signup: 3, minPlayers: 2, prize: 300 } }); await world.listen(); });
afterEach(async () => { await world.close(); });

const bot = () => new Bot(world);

/** Place a player in a zone at a position. */
function place(name: string, zoneId: string, x: number, z: number) {
  const p = world.player(name);
  const zone = world.game.zones.get(zoneId)!;
  world.game.transfer(p, zone, x, z);
  return p;
}

function nearestMonster(zoneId: string, x: number, z: number, type?: string): Monster {
  const zone = world.game.zones.get(zoneId)!;
  let best: Monster | null = null, bd = Infinity;
  for (const e of zone.ents.values()) {
    if (e instanceof Monster && !e.dead && (!type || e.type === type)) {
      const d = (e.x - x) ** 2 + (e.z - z) ** 2;
      if (d < bd) { bd = d; best = e; }
    }
  }
  return best!;
}

describe('accounts & characters', () => {
  it('registers, rejects duplicates and bad passwords, creates characters and enters the world', async () => {
    const a = await bot().connect();
    a.send({ t: 'register', user: 'alice', pass: 'secret123' });
    const auth = await a.next('auth');
    expect(auth.chars).toEqual([]);
    a.send({ t: 'createChar', name: 'Alice', cls: 'arcanist' });
    const chars = await a.next('chars');
    expect(chars.chars[0]).toMatchObject({ name: 'Alice', cls: 'arcanist', level: 1 });

    const b = await bot().connect();
    b.send({ t: 'register', user: 'ALICE', pass: 'whatever1' });
    expect((await b.next('err')).msg).toMatch(/taken/);
    b.send({ t: 'login', user: 'alice', pass: 'wrongpass' });
    expect((await b.next('err')).msg).toMatch(/Invalid/);
    b.send({ t: 'register', user: 'bob', pass: 'secret123' });
    await b.next('auth');
    b.send({ t: 'createChar', name: 'alice', cls: 'vanguard' });
    expect((await b.next('err')).msg).toMatch(/taken/);

    a.send({ t: 'selectChar', id: chars.chars[0].id });
    const enter = await a.next('enter');
    expect(enter.zone.def).toBe('town');
    expect(enter.char.inventory[0]?.slot).toBe('potion');
    const snap = await a.next('snap', s => s.ents.some(e => e.id === enter.you));
    expect(snap.ents.some(e => e.k === 'npc')).toBe(true);
    expect(snap.ents.some(e => e.k === 'po')).toBe(true);
  });
});

describe('PvE combat & progression', () => {
  it('kills a monster with basic attacks and gains xp and gold', async () => {
    const a = await bot().join('Grim', 'vanguard');
    const m = nearestMonster('wilds', 30, 70, 'gloomfang');
    const p = place('Grim', 'wilds', m.x + 1.5, m.z);
    const gold = p.char.gold;
    a.send({ t: 'attack', id: m.id });
    await world.until(() => m.dead, 1200, 'monster death');
    expect(p.char.xp).toBeGreaterThan(0);
    expect(p.char.gold).toBeGreaterThan(gold);
    await world.step(2);
    expect(a.all('char').length).toBeGreaterThan(0);
  });

  it('casts skills: mana, cooldowns and projectile damage', async () => {
    const a = await bot().join('Mage', 'arcanist');
    const m = nearestMonster('wilds', 76, 82); // lone camp member, approached from open ground
    const p = place('Mage', 'wilds', m.x - 7, m.z - 7);
    const zone = p.zone!;
    const mp = p.mp;
    a.send({ t: 'cast', slot: 0, x: m.x, z: m.z });
    await world.until(() => [...zone.ents.values()].some(e => e instanceof Monster && e.hp < e.mhp), 100, 'firebolt hit');
    expect(p.mp).toBeLessThan(mp);
    expect(p.cds[0]).toBeGreaterThan(0);
    const snap = await a.next('snap');
    expect(snap.me.cds[0]).toBeGreaterThanOrEqual(0);
  });

  it('levels up and allocates stat points', async () => {
    const a = await bot().join('Leveler', 'shadowstalker');
    const p = world.player('Leveler');
    const m = nearestMonster('wilds', 30, 70);
    place('Leveler', 'wilds', m.x + 1.2, m.z);
    p.char.xp = xpToNext(1) - 1;
    m.hp = 1;
    a.send({ t: 'attack', id: m.id });
    await world.until(() => p.char.level === 2, 200, 'level up');
    expect(p.char.unspent).toBe(5);
    const hp = p.mhp;
    a.send({ t: 'alloc', stat: 'vit' });
    await a.next('char', c => c.char.unspent === 4);
    expect(p.mhp).toBeGreaterThan(hp);
  });

  it('cannot fight in town', async () => {
    const a = await bot().join('Peace', 'arcanist');
    a.send({ t: 'cast', slot: 0, x: 40, z: 34 });
    expect((await a.next('toast')).text).toMatch(/town/);
  });

  it('buys and uses potions, equips and sells items', async () => {
    const a = await bot().join('Shopper', 'vanguard');
    const p = world.player('Shopper');
    p.char.gold = 100;
    a.send({ t: 'buy', what: 'potion' });
    await a.next('char', c => c.char.gold === 85);
    expect(p.char.inventory[0]?.qty).toBe(4);
    p.hp = 10;
    a.send({ t: 'potion' });
    await world.until(() => p.hp > 10, 20, 'potion heal');
    // loot → equip → unequip → sell
    const zone = p.zone!;
    const { makeItem, mulberry32 } = await import('@mb/shared');
    const helm = makeItem('leather_cap', 1, 'magic', mulberry32(1));
    const loot = zone.dropLoot(p.x + 1, p.z, helm, new Set([p.id]));
    a.send({ t: 'pickup', id: loot.id });
    await world.until(() => p.char.inventory.some(i => i?.id === helm.id), 100, 'pickup');
    const idx = p.char.inventory.findIndex(i => i?.id === helm.id);
    const armor = p.armor;
    a.send({ t: 'equip', idx });
    await world.until(() => p.char.equipment.helm?.id === helm.id, 20, 'equip');
    expect(p.armor).toBeGreaterThan(armor);
    a.send({ t: 'unequip', slot: 'helm' });
    await world.until(() => !p.char.equipment.helm, 20, 'unequip');
    const gold = p.char.gold;
    a.send({ t: 'sell', idx: p.char.inventory.findIndex(i => i?.id === helm.id) });
    await world.until(() => p.char.gold > gold, 20, 'sell');
  });

  it('dies, loses some gold and respawns in town', async () => {
    const a = await bot().join('Doomed', 'arcanist');
    const p = world.player('Doomed');
    p.char.gold = 100;
    const m = nearestMonster('wilds', 128, 36);
    place('Doomed', 'wilds', m.x + 2, m.z);
    p.hp = 1;
    await world.until(() => p.dead, 400, 'death');
    expect(p.char.gold).toBe(95);
    a.send({ t: 'respawn' });
    const enter = await a.next('enter');
    expect(enter.zone.def).toBe('town');
    expect(p.hp).toBe(p.mhp);
  });

  it('uses portals between zones and respects level requirements', async () => {
    const a = await bot().join('Walker', 'vanguard');
    const portal = ZONES.town.portals[0];
    a.send({ t: 'move', x: portal.x, z: portal.z });
    const enter = await a.next('enter', e => e.zone.def === 'wilds', 800);
    expect(enter.zone.name).toBe('Whispering Wilds');
    // frontier requires level 12
    place('Walker', 'town', 32, 12);
    a.send({ t: 'move', x: 32, z: 6 });
    expect((await a.next('toast', t => /requires/.test(t.text), 400)).text).toMatch(/level 12/);
  });
});

describe('parties & chat', () => {
  it('invites, shares party chat, and allies cannot hurt each other in PvP zones', async () => {
    const a = await bot().join('Lead', 'vanguard');
    const b = await bot().join('Mate', 'arcanist');
    a.send({ t: 'party', op: 'invite', name: 'mate' });
    expect((await b.next('partyInvite')).from).toBe('Lead');
    b.send({ t: 'party', op: 'accept' });
    const party = await a.next('party', m => (m.party?.members.length ?? 0) === 2);
    expect(party.party!.leader).toBe('Lead');

    b.send({ t: 'chat', ch: 'party', text: 'hello team' });
    expect((await a.next('chat', c => c.ch === 'party' && c.from === 'Mate')).text).toBe('hello team');
    a.send({ t: 'chat', ch: 'whisper', to: 'Mate', text: 'psst' });
    expect((await b.next('chat', c => c.ch === 'whisper')).text).toBe('psst');

    const pa = world.player('Lead'), pb = world.player('Mate');
    pa.char.level = pb.char.level = 12;
    place('Lead', 'frontier', 70, 120);
    place('Mate', 'frontier', 71, 120);
    expect(pa.zone!.hostile(pa, pb)).toBe(false);
    a.send({ t: 'party', op: 'leave' });
    await b.next('party', m => m.party === null);
    expect(pa.zone!.hostile(pa, pb)).toBe(true);
  });
});

describe('open-world PvP', () => {
  it('lets strangers fight in the Ashen Frontier and awards honor', async () => {
    const a = await bot().join('Hunter', 'vanguard');
    await bot().join('Prey', 'arcanist');
    const pa = world.player('Hunter'), pb = world.player('Prey');
    pa.char.level = pb.char.level = 12;
    place('Hunter', 'frontier', 70, 120);
    place('Prey', 'frontier', 71.5, 120);
    pb.hp = 5;
    a.send({ t: 'attack', id: pb.id });
    await world.until(() => pb.dead, 200, 'pvp kill');
    expect(pa.char.pvpKills).toBe(1);
    expect(pa.char.honor).toBeGreaterThan(0);
  });
});

describe('guilds', () => {
  it('creates a guild, invites members, chats, and handles leadership', async () => {
    const a = await bot().join('Founder', 'vanguard');
    const b = await bot().join('Recruit', 'beastcaller');
    a.send({ t: 'guild', op: 'create', name: 'Iron Oath', tag: 'IRON' });
    expect((await a.next('err')).msg).toMatch(/100 gold/);
    world.player('Founder').char.gold = 150;
    a.send({ t: 'guild', op: 'create', name: 'Iron Oath', tag: 'IRON' });
    const g = await a.next('guild', m => !!m.guild);
    expect(g.guild!.tag).toBe('IRON');
    expect(world.player('Founder').char.gold).toBe(50);

    a.send({ t: 'guild', op: 'invite', name: 'Recruit' });
    expect((await b.next('guildInvite')).guild).toBe('Iron Oath');
    b.send({ t: 'guild', op: 'accept' });
    await a.next('guild', m => m.guild?.members.length === 2);
    b.send({ t: 'chat', ch: 'guild', text: 'for the oath' });
    expect((await a.next('chat', c => c.ch === 'guild' && c.from === 'Recruit')).text).toBe('for the oath');

    // tag visible in snapshots
    const snap = await a.next('snap', s => s.ents.some(e => e.n === 'Recruit' && e.g === 'IRON'));
    expect(snap).toBeTruthy();

    a.send({ t: 'guild', op: 'promote', name: 'Recruit' });
    await a.next('guild', m => m.guild?.members.find(x => x.name === 'Recruit')?.rank === 'officer');
    a.send({ t: 'guild', op: 'leave' });
    const after = await b.next('guild', m => m.guild?.members.length === 1);
    expect(after.guild!.members[0]).toMatchObject({ name: 'Recruit', rank: 'leader' });
  });
});

describe('arena', () => {
  it('matches two players 1v1, fights to the death, updates rating and returns them', async () => {
    const a = await bot().join('Duelist', 'vanguard');
    const b = await bot().join('Rival', 'shadowstalker');
    a.send({ t: 'arena', op: 'queue', mode: '1v1' });
    b.send({ t: 'arena', op: 'queue', mode: '1v1' });
    await a.next('match', m => m.state === 'countdown');
    const pa = world.player('Duelist'), pb = world.player('Rival');
    expect(pa.zone).toBe(pb.zone);
    expect(pa.zone!.arena).toBe(true);
    expect(pa.team).not.toBe(pb.team);
    // frozen during countdown
    a.send({ t: 'attack', id: pb.id });
    await a.next('match', m => m.state === 'fight', 200);
    pb.hp = 3;
    pa.x = pb.x - 2; pa.z = pb.z;
    a.send({ t: 'attack', id: pb.id });
    const end = await a.next('match', m => m.state === 'end', 400);
    expect(end.result).toBe('win');
    expect(end.ratingDelta).toBe(16);
    expect(pa.char.rating).toBe(1516);
    expect(pb.char.rating).toBe(1484);
    expect(pa.char.arenaWins).toBe(1);
    const back = await b.next('enter', e => e.zone.def === 'town', 200);
    expect(back).toBeTruthy();
    expect(pb.dead).toBe(false);
    expect(world.game.zones.size).toBe(3);
  });

  it('runs 2v2 matches with mixed teams', async () => {
    const bots = await Promise.all(['Aa', 'Bb', 'Cc', 'Dd'].map(async (n) => bot().join(`Fighter${n}`, 'vanguard')));
    for (const b of bots) b.send({ t: 'arena', op: 'queue', mode: '2v2' });
    await bots[0].next('match', m => m.state === 'countdown');
    const ps = ['Aa', 'Bb', 'Cc', 'Dd'].map(n => world.player(`Fighter${n}`));
    const teams = ps.map(p => p.team);
    expect(teams.filter(t => t === 1)).toHaveLength(2);
    expect(teams.filter(t => t === 2)).toHaveLength(2);
    const [t1a, t1b] = ps.filter(p => p.team === 1);
    expect(t1a.zone!.hostile(t1a, t1b)).toBe(false);
  });
});

describe('tournaments', () => {
  it('runs a 3-player single-elimination bracket to a champion', async () => {
    const names = ['Alpha', 'Bravo', 'Charlie'];
    const bots = [];
    for (const n of names) bots.push(await bot().join(n, 'vanguard'));
    world.game.tourney.openSignup();
    for (const b of bots) b.send({ t: 'tourney', op: 'join' });
    await bots[0].next('tourney', m => m.info.entrants.length === 3);
    // signup closes after 3s → bracket of [pair, bye]
    await bots[0].next('tourney', m => m.info.state === 'running', 200);

    for (let round = 0; round < 3 && world.game.tourney.state === 'running'; round++) {
      await world.until(() => world.game.arena.matches.size > 0 || world.game.tourney.state !== 'running', 200, 'tourney match');
      if (world.game.tourney.state !== 'running') break;
      const match = [...world.game.arena.matches.values()][0];
      await world.until(() => match.state === 'fight', 200, 'fight');
      const loser = world.game.online.get(match.teams[1][0].id)!;
      loser.hp = 0;
      (loser.zone as any).applyDamage(loser, null, 999, false);
      await world.until(() => !world.game.arena.matches.has(match.id), 400, 'match cleanup');
    }
    expect(world.game.tourney.state).toBe('finished');
    const champ = world.game.store.char(world.game.tourney.champion!)!;
    expect(champ.titles).toContain('Champion');
    expect(champ.gold).toBeGreaterThanOrEqual(300);
    await world.step(2);
    const info = bots[0].all('tourney').find(m => m.info.state === 'finished')!;
    expect(info.info.champion).toBe(champ.name);
  });
});

describe('raids', () => {
  it('requires level 10, puts the party in one instance, and the boss drops personal loot', async () => {
    const a = await bot().join('Tank', 'vanguard');
    const b = await bot().join('Healer', 'beastcaller');
    a.send({ t: 'raid', op: 'enter' });
    expect((await a.next('err')).msg).toMatch(/level 10/);
    const pa = world.player('Tank'), pb = world.player('Healer');
    pa.char.level = pb.char.level = 15;
    a.send({ t: 'party', op: 'invite', name: 'Healer' });
    await b.next('partyInvite');
    b.send({ t: 'party', op: 'accept' });
    await a.next('party', m => m.party?.members.length === 2);
    a.send({ t: 'raid', op: 'enter' });
    b.send({ t: 'raid', op: 'enter' });
    await a.next('enter', e => e.zone.def === 'raid');
    await b.next('enter', e => e.zone.def === 'raid');
    expect(pa.zone).toBe(pb.zone);
    const zone = pa.zone!;
    const boss = zone.boss!;
    expect(boss.def.boss).toBe(true);
    // engage: phase transition summons adds; then kill
    pa.x = boss.x; pa.z = boss.z + 5;
    pb.x = boss.x + 3; pb.z = boss.z + 6;
    a.send({ t: 'attack', id: boss.id });
    await world.until(() => boss.threat.size > 0, 200, 'boss engage');
    boss.hp = boss.mhp * 0.5;
    await world.until(() => boss.phase === 1, 100, 'phase 1 adds');
    expect([...zone.ents.values()].filter(e => e instanceof Monster && e.campId === -3).length).toBeGreaterThan(0);
    boss.hp = 1;
    pa.hp = pa.mhp; pb.hp = pb.mhp;
    await world.until(() => boss.dead, 200, 'boss death');
    expect(pa.char.titles).toContain('Wyrmslayer');
    expect(pb.char.raidClears).toBe(1);
    const loots = [...zone.ents.values()].filter(e => e.kind === 'l');
    expect(loots.length).toBe(4);
  });

  it('resets the boss when the raid wipes', async () => {
    await bot().join('Solo', 'vanguard');
    const p = world.player('Solo');
    p.char.level = 10;
    world.game.zones.get('town');
    const sess = p.session;
    await world.game.handle(sess, { t: 'raid', op: 'enter' });
    const zone = p.zone!;
    const boss = zone.boss!;
    p.x = boss.x; p.z = boss.z + 4;
    await world.until(() => boss.engagedAt > 0, 200, 'engage');
    boss.hp = 500;
    p.hp = 1;
    await world.until(() => p.dead, 400, 'wipe');
    await world.until(() => boss.hp === boss.mhp, 100, 'boss reset');
  });
});

describe('persistence', () => {
  it('saves and reloads accounts, characters and guilds', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-'));
    try {
      const store = new Store(dir);
      const acc = await store.createAccount('saver', 'secret123');
      store.saveGuild({ id: 'g1', name: 'Keepers', tag: 'KEEP', leaderId: 'c1', officers: [], members: ['c1'], motd: '', createdAt: 1 });
      await store.close();
      const again = new Store(dir);
      expect(await again.verify(again.findAccountByUser('SAVER')!, 'secret123')).toBe(true);
      expect(await again.verify(again.account(acc.id), 'nope')).toBe(false);
      expect(again.guildByTag('keep')?.name).toBe('Keepers');
      await again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
