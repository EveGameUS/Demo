import { GUILD_COST, validateGuildTag, type GuildInfo } from '@mb/shared';
import { newId, type GuildRecord } from './store';
import type { Game } from './game';
import type { Player } from './entities';

export class GuildManager {
  constructor(private game: Game) {}

  private get store() { return this.game.store; }

  of(p: Player): GuildRecord | null {
    return p.char.guildId ? this.store.guild(p.char.guildId) ?? null : null;
  }

  rank(g: GuildRecord, charId: string): 'leader' | 'officer' | 'member' {
    return g.leaderId === charId ? 'leader' : g.officers.includes(charId) ? 'officer' : 'member';
  }

  info(g: GuildRecord): GuildInfo {
    const members = g.members.map(id => {
      const c = this.store.char(id);
      return {
        id, name: c?.name ?? '?', cls: c?.cls ?? 'vanguard', level: c?.level ?? 1,
        online: this.game.online.has(id), rank: this.rank(g, id),
      };
    });
    const order = { leader: 0, officer: 1, member: 2 };
    members.sort((a, b) => order[a.rank] - order[b.rank] || Number(b.online) - Number(a.online) || b.level - a.level);
    return { id: g.id, name: g.name, tag: g.tag, leaderId: g.leaderId, officers: g.officers, members, motd: g.motd, createdAt: g.createdAt };
  }

  push(g: GuildRecord) {
    const info = this.info(g);
    for (const id of g.members) {
      const pl = this.game.online.get(id);
      if (pl) { pl.session.guildTag = g.tag; pl.session.send({ t: 'guild', guild: info }); }
    }
  }

  chat(g: GuildRecord, text: string) {
    for (const id of g.members) this.game.online.get(id)?.session.send({ t: 'chat', ch: 'guild', from: '', text });
  }

  create(p: Player, name: string, tag: string) {
    name = (name ?? '').trim().replace(/\s+/g, ' ');
    if (this.of(p)) return p.session.err('You are already in a guild.');
    if (!/^[A-Za-z][A-Za-z ']{2,23}$/.test(name)) return p.session.err('Guild names must be 3-24 letters.');
    const tagErr = validateGuildTag(tag ?? '');
    if (tagErr) return p.session.err(tagErr);
    if (this.store.guildByName(name)) return p.session.err('That guild name is taken.');
    if (this.store.guildByTag(tag)) return p.session.err('That guild tag is taken.');
    if (p.char.gold < GUILD_COST) return p.session.err(`Founding a guild costs ${GUILD_COST} gold.`);
    p.char.gold -= GUILD_COST;
    const g: GuildRecord = { id: newId(), name, tag: tag.toUpperCase(), leaderId: p.char.id, officers: [], members: [p.char.id], motd: `Welcome to ${name}!`, createdAt: Date.now() };
    this.store.saveGuild(g);
    p.char.guildId = g.id;
    this.store.saveChar(p.char);
    this.game.sendChar(p);
    this.push(g);
    this.game.broadcastSystem(`${p.name} founded the guild <${g.tag}> ${g.name}!`);
  }

  invite(p: Player, name: string) {
    const g = this.of(p);
    if (!g) return p.session.err('You are not in a guild.');
    if (this.rank(g, p.char.id) === 'member') return p.session.err('Only leaders and officers can invite.');
    const target = this.game.findOnline(name);
    if (!target) return p.session.err(`${name} is not online.`);
    if (target.char.guildId) return p.session.err(`${target.name} is already in a guild.`);
    target.session.guildInvite = { from: p.char.id, guildId: g.id, at: Date.now() };
    target.session.send({ t: 'guildInvite', from: p.name, guild: g.name });
    p.session.sys(`Invited ${target.name} to ${g.name}.`);
  }

  accept(p: Player) {
    const inv = p.session.guildInvite;
    p.session.guildInvite = null;
    if (!inv || Date.now() - inv.at > 120_000) return p.session.err('No pending guild invite.');
    if (p.char.guildId) return p.session.err('You are already in a guild.');
    const g = this.store.guild(inv.guildId);
    if (!g) return p.session.err('That guild no longer exists.');
    g.members.push(p.char.id);
    p.char.guildId = g.id;
    this.store.saveGuild(g);
    this.store.saveChar(p.char);
    this.chat(g, `${p.name} has joined the guild.`);
    this.push(g);
  }

  decline(p: Player) { p.session.guildInvite = null; }

  leave(p: Player) {
    const g = this.of(p);
    if (!g) return p.session.err('You are not in a guild.');
    this.removeMember(g, p.char.id);
    p.session.guildTag = undefined;
    p.session.send({ t: 'guild', guild: null });
    this.chat(g, `${p.name} has left the guild.`);
    p.session.sys(`You left ${g.name}.`);
  }

  /** Removes a member; handles leadership succession and disbanding. Also used when a character is deleted. */
  removeMember(g: GuildRecord, charId: string) {
    g.members = g.members.filter(m => m !== charId);
    g.officers = g.officers.filter(m => m !== charId);
    const c = this.store.char(charId);
    if (c) { delete c.guildId; this.store.saveChar(c); }
    if (g.members.length === 0) { this.store.deleteGuild(g.id); return; }
    if (g.leaderId === charId) {
      g.leaderId = g.officers[0] ?? g.members[0];
      g.officers = g.officers.filter(m => m !== g.leaderId);
      this.chat(g, `${this.game.charName(g.leaderId)} is now the guild leader.`);
    }
    this.store.saveGuild(g);
    this.push(g);
  }

  private member(g: GuildRecord, name: string) {
    return g.members.find(id => this.game.charName(id).toLowerCase() === (name ?? '').toLowerCase());
  }

  kick(p: Player, name: string) {
    const g = this.of(p);
    if (!g) return p.session.err('You are not in a guild.');
    const target = this.member(g, name);
    if (!target || target === p.char.id) return p.session.err('No such guild member.');
    const myRank = this.rank(g, p.char.id), theirRank = this.rank(g, target);
    if (myRank === 'member' || (myRank === 'officer' && theirRank !== 'member')) return p.session.err('You do not have permission to remove that member.');
    this.removeMember(g, target);
    const tp = this.game.online.get(target);
    if (tp) { tp.session.guildTag = undefined; tp.session.send({ t: 'guild', guild: null }); tp.session.sys(`You were removed from ${g.name}.`); }
    this.chat(g, `${this.game.charName(target)} was removed from the guild.`);
  }

  promote(p: Player, name: string) {
    const g = this.of(p);
    if (!g || g.leaderId !== p.char.id) return p.session.err('Only the guild leader can promote.');
    const target = this.member(g, name);
    if (!target || target === p.char.id) return p.session.err('No such guild member.');
    if (g.officers.includes(target)) {
      g.officers = g.officers.filter(x => x !== target);
      g.officers.push(p.char.id);
      g.leaderId = target;
      this.chat(g, `${this.game.charName(target)} is now the guild leader.`);
    } else {
      g.officers.push(target);
      this.chat(g, `${this.game.charName(target)} was promoted to officer.`);
    }
    this.store.saveGuild(g);
    this.push(g);
  }

  demote(p: Player, name: string) {
    const g = this.of(p);
    if (!g || g.leaderId !== p.char.id) return p.session.err('Only the guild leader can demote.');
    const target = this.member(g, name);
    if (!target || !g.officers.includes(target)) return p.session.err('That member is not an officer.');
    g.officers = g.officers.filter(x => x !== target);
    this.store.saveGuild(g);
    this.chat(g, `${this.game.charName(target)} was demoted to member.`);
    this.push(g);
  }

  motd(p: Player, text: string) {
    const g = this.of(p);
    if (!g || this.rank(g, p.char.id) === 'member') return p.session.err('Only leaders and officers can set the message of the day.');
    g.motd = (text ?? '').slice(0, 200);
    this.store.saveGuild(g);
    this.push(g);
  }
}
