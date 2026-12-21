import type { PartyInfo } from '@mb/shared';
import { newId } from './store';
import type { Game } from './game';
import type { Player } from './entities';

export const MAX_PARTY = 5;

export interface Party { id: string; leader: string; members: string[] } // char ids

export class PartyManager {
  parties = new Map<string, Party>();
  byChar = new Map<string, string>();

  constructor(private game: Game) {}

  of(charId: string): Party | null {
    const id = this.byChar.get(charId);
    return id ? this.parties.get(id) ?? null : null;
  }

  same(a: Player, b: Player): boolean {
    const pa = this.byChar.get(a.char.id);
    return !!pa && pa === this.byChar.get(b.char.id);
  }

  onlineMembers(p: Player): Player[] {
    const party = this.of(p.char.id);
    if (!party) return [p];
    return party.members.map(id => this.game.online.get(id)).filter((x): x is Player => !!x);
  }

  invite(from: Player, name: string) {
    const target = this.game.findOnline(name);
    if (!target) return from.session.err(`${name} is not online.`);
    if (target === from) return from.session.err('You cannot invite yourself.');
    if (this.of(target.char.id)) return from.session.err(`${target.name} is already in a party.`);
    const party = this.of(from.char.id);
    if (party && party.leader !== from.char.id) return from.session.err('Only the party leader can invite.');
    if (party && party.members.length >= MAX_PARTY) return from.session.err('Your party is full.');
    target.session.partyInvite = { from: from.char.id, partyId: party?.id ?? '', at: Date.now() };
    target.session.send({ t: 'partyInvite', from: from.name });
    from.session.sys(`Invited ${target.name} to your party.`);
  }

  accept(p: Player) {
    const inv = p.session.partyInvite;
    p.session.partyInvite = null;
    if (!inv || Date.now() - inv.at > 60_000) return p.session.err('No pending party invite.');
    if (this.of(p.char.id)) return p.session.err('You are already in a party.');
    const inviter = this.game.online.get(inv.from);
    if (!inviter) return p.session.err('The inviter is no longer online.');
    let party = this.of(inviter.char.id);
    if (!party) {
      party = { id: newId(), leader: inviter.char.id, members: [inviter.char.id] };
      this.parties.set(party.id, party);
      this.byChar.set(inviter.char.id, party.id);
    }
    if (party.members.length >= MAX_PARTY) return p.session.err('That party is full.');
    party.members.push(p.char.id);
    this.byChar.set(p.char.id, party.id);
    this.notifyChat(party, `${p.name} joined the party.`);
    this.push(party);
  }

  decline(p: Player) {
    const inv = p.session.partyInvite;
    p.session.partyInvite = null;
    if (inv) this.game.online.get(inv.from)?.session.sys(`${p.name} declined your party invite.`);
  }

  leave(p: Player) {
    const party = this.of(p.char.id);
    if (!party) return;
    this.removeMember(party, p.char.id);
    p.session.send({ t: 'party', party: null });
    this.notifyChat(party, `${p.name} left the party.`);
  }

  kick(p: Player, name: string) {
    const party = this.of(p.char.id);
    if (!party || party.leader !== p.char.id) return p.session.err('Only the party leader can remove members.');
    const target = party.members.find(id => this.game.charName(id).toLowerCase() === name.toLowerCase());
    if (!target || target === p.char.id) return p.session.err('No such party member.');
    this.removeMember(party, target);
    const tp = this.game.online.get(target);
    tp?.session.send({ t: 'party', party: null });
    tp?.session.sys('You were removed from the party.');
    this.notifyChat(party, `${this.game.charName(target)} was removed from the party.`);
  }

  promote(p: Player, name: string) {
    const party = this.of(p.char.id);
    if (!party || party.leader !== p.char.id) return p.session.err('Only the party leader can promote.');
    const target = party.members.find(id => this.game.charName(id).toLowerCase() === name.toLowerCase());
    if (!target) return p.session.err('No such party member.');
    party.leader = target;
    this.notifyChat(party, `${this.game.charName(target)} is now the party leader.`);
    this.push(party);
  }

  private removeMember(party: Party, charId: string) {
    party.members = party.members.filter(m => m !== charId);
    this.byChar.delete(charId);
    if (party.members.length <= 1) {
      for (const m of party.members) {
        this.byChar.delete(m);
        this.game.online.get(m)?.session.send({ t: 'party', party: null });
        this.game.online.get(m)?.session.sys('Your party has disbanded.');
      }
      this.parties.delete(party.id);
      return;
    }
    if (party.leader === charId) party.leader = party.members[0];
    this.push(party);
  }

  info(party: Party): PartyInfo {
    return {
      leader: this.game.charName(party.leader),
      members: party.members.map(id => {
        const pl = this.game.online.get(id);
        const c = pl?.char ?? this.game.store.char(id);
        return {
          name: c?.name ?? '?', cls: c?.cls ?? 'vanguard', level: c?.level ?? 1,
          hp: pl ? Math.ceil(pl.hp) : 0, mhp: pl?.mhp ?? 1, zone: pl ? pl.zoneName : 'Offline', online: !!pl,
        };
      }),
    };
  }

  push(party: Party) {
    const info = this.info(party);
    for (const m of party.members) this.game.online.get(m)?.session.send({ t: 'party', party: info });
  }

  pushAll() { for (const party of this.parties.values()) this.push(party); }

  notifyChat(party: Party, text: string) {
    for (const m of party.members) this.game.online.get(m)?.session.send({ t: 'chat', ch: 'party', from: '', text });
  }
}
