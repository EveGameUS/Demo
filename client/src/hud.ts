// In-game HUD and panels (plain DOM; rebuilt on state changes, updated per frame where needed).
import {
  CLASSES, GUILD_COST, ITEM_BASES, POTION_PRICE, RARITY_INFO, SKILLS, SLOTS, SLOT_LABEL, ST, ZONES,
  canEquip, itemTooltipLines, xpToNext,
  type ChatChannel, type Item, type Slot, type Stat,
} from '@mb/shared';
import { escapeHtml } from './world';
import type { App } from './main';

export type PanelId = 'char' | 'inv' | 'guild' | 'party' | 'pvp' | 'raid' | 'vendor' | 'help' | null;

const SLOT_ICON: Record<string, string> = { helm: '🪖', chest: '🥋', gloves: '🧤', boots: '🥾', ring: '💍', amulet: '📿', potion: '🧪' };
const WEAPON_ICON: Record<string, string> = { oak_staff: '🪄', runed_staff: '🪄', hunting_bow: '🏹', yew_longbow: '🏹', iron_axe: '🪓', war_maul: '🔨', twin_daggers: '🗡️', moon_kris: '🗡️' };
export const itemIcon = (it: Item) => (it.slot === 'weapon' ? WEAPON_ICON[it.base] ?? '⚔️' : SLOT_ICON[it.slot] ?? '❔');
const KEYS = ['Q', 'W', 'E', 'R'];

export class Hud {
  root: HTMLElement;
  panel: PanelId = null;
  private els: Record<string, HTMLElement> = {};
  private tooltip: HTMLDivElement;
  private minimapCtx: CanvasRenderingContext2D | null = null;
  private lastWhisper = '';
  private chatLines = 0;
  pvpTab: 'arena' | 'tourney' = 'arena';
  matchEndsAt = 0;
  matchLabel = '';

  constructor(private app: App) {
    this.root = document.getElementById('ui')!;
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'tooltip hidden';
    document.body.appendChild(this.tooltip);
  }

  // ------------------------------------------------------------------ build
  build() {
    const touch = matchMedia('(pointer: coarse)').matches;
    this.root.innerHTML = `
      <div class="menu">
        <button class="btn" data-act="panel" data-arg="char" title="Character (C)">🧙<span class="lbl"> Character</span><span class="badge hidden" id="pts"></span></button>
        <button class="btn" data-act="panel" data-arg="inv" title="Inventory (I)">🎒<span class="lbl"> Bag</span></button>
        <button class="btn" data-act="panel" data-arg="party" title="Party (P)">👥<span class="lbl"> Party</span></button>
        <button class="btn" data-act="panel" data-arg="guild" title="Guild (G)">🏰<span class="lbl"> Guild</span></button>
        <button class="btn" data-act="panel" data-arg="pvp" title="Arena & Tournaments (K)">⚔️<span class="lbl"> PvP</span></button>
        <button class="btn" data-act="panel" data-arg="raid" title="Raid">🐉<span class="lbl"> Raid</span></button>
        <button class="btn" data-act="panel" data-arg="help" title="Help (H)">❔</button>
        <button class="btn" data-act="logout" title="Character select">⏏</button>
      </div>
      <div class="party-frames" id="pframes"></div>
      <div class="topinfo">
        <canvas class="minimap" id="minimap" width="170" height="170"></canvas>
        <div class="zone-name" id="zname"></div>
        <div class="meta" id="meta"></div>
      </div>
      <div class="target-frame hidden" id="tframe"><div id="tname"></div><div class="bar"><div id="tbar"></div><span id="ttxt"></span></div></div>
      <div class="match-timer hidden" id="mtimer"></div>
      <div class="chat">
        <div class="chat-log" id="chatlog"></div>
        <input class="input hidden" id="chatin" maxlength="200" placeholder="Say something... (/help for commands)" />
      </div>
      <div class="hud-bottom">
        <div class="orb hp"><div class="fill" id="hpfill"></div><div class="txt" id="hptxt"></div></div>
        <div class="bar-mid">
          <div class="skills" id="skillbar"></div>
          <div class="xpbar" title="Experience"><div id="xpfill"></div></div>
        </div>
        <div class="orb mp"><div class="fill" id="mpfill"></div><div class="txt" id="mptxt"></div></div>
      </div>
      <div class="toasts" id="toasts"></div>
      <div id="panelhost"></div>
      <div id="modalhost"></div>
      ${touch ? `<div class="touch"><div class="joystick" id="joy"><div class="knob" id="knob"></div></div><div class="tbtns" id="tbtns"></div></div>` : ''}
    `;
    for (const id of ['pts', 'pframes', 'zname', 'meta', 'tframe', 'tname', 'tbar', 'ttxt', 'chatlog', 'chatin', 'hpfill', 'hptxt', 'mpfill', 'mptxt', 'xpfill', 'skillbar', 'toasts', 'panelhost', 'modalhost', 'mtimer', 'tbtns']) {
      const el = document.getElementById(id);
      if (el) this.els[id] = el;
    }
    this.minimapCtx = (document.getElementById('minimap') as HTMLCanvasElement).getContext('2d');
    if (innerWidth < 900) this.root.querySelectorAll('.menu .lbl').forEach(e => e.classList.add('hidden'));
    this.root.addEventListener('click', e => this.onClick(e));
    this.root.addEventListener('contextmenu', e => { e.preventDefault(); this.onClick(e, true); });
    this.root.addEventListener('mouseover', e => this.onHover(e));
    this.root.addEventListener('mouseout', () => this.tooltip.classList.add('hidden'));
    this.root.addEventListener('mousemove', e => { if (!this.tooltip.classList.contains('hidden')) this.placeTooltip(e.clientX, e.clientY); });
    const chatin = this.els.chatin as HTMLInputElement;
    chatin.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { this.submitChat(chatin.value); chatin.value = ''; chatin.blur(); chatin.classList.add('hidden'); }
      if (e.key === 'Escape') { chatin.value = ''; chatin.blur(); chatin.classList.add('hidden'); }
    });
    this.refreshChar();
  }

  get chatOpen() { return document.activeElement === this.els.chatin || document.activeElement?.tagName === 'INPUT'; }
  openChat(prefix = '') {
    const c = this.els.chatin as HTMLInputElement;
    c.classList.remove('hidden');
    c.value = prefix;
    c.focus();
  }

  // ------------------------------------------------------------------ per-frame
  frame() {
    const app = this.app;
    const me = app.world.views.get(app.selfId);
    const st = app.me;
    if (me && st) {
      const hp = me.s.hp ?? 0, mhp = me.s.mhp ?? 1;
      this.els.hpfill.style.height = `${(hp / mhp) * 100}%`;
      this.els.hptxt.textContent = `${hp}`;
      this.els.mpfill.style.height = `${(st.mp / (st.mmp || 1)) * 100}%`;
      this.els.mptxt.textContent = `${st.mp}`;
      const cls = app.char ? CLASSES[app.char.cls] : null;
      const slots = this.els.skillbar.children;
      cls?.skills.forEach((sk, i) => {
        const el = slots[i] as HTMLElement | undefined;
        if (!el) return;
        const cd = st.cds[i] ?? 0, max = st.cdMax[i] || 1;
        const cdEl = el.querySelector('.cd') as HTMLElement;
        cdEl.style.setProperty('--p', cd > 0 ? `${(cd / max) * 100}%` : '0%');
        cdEl.textContent = cd > 0 ? (cd >= 1 ? cd.toFixed(0) : cd.toFixed(1)) : '';
        el.classList.toggle('nomana', st.mp < SKILLS[sk].mana);
      });
      const pot = slots[4] as HTMLElement | undefined;
      if (pot) {
        const cdEl = pot.querySelector('.cd') as HTMLElement;
        cdEl.style.setProperty('--p', st.potCd > 0 ? `${(st.potCd / 8) * 100}%` : '0%');
        cdEl.textContent = st.potCd > 0 ? st.potCd.toFixed(0) : '';
      }
      // touch buttons cooldowns
      const tb = this.els.tbtns;
      if (tb) cls?.skills.forEach((_, i) => {
        const el = tb.querySelector(`[data-slot="${i}"] .cd`) as HTMLElement | null;
        if (!el) return;
        const cd = st.cds[i] ?? 0, max = st.cdMax[i] || 1;
        el.style.setProperty('--p', cd > 0 ? `${(cd / max) * 100}%` : '0%');
        el.textContent = cd > 0 ? cd.toFixed(0) : '';
      });
    }
    // target frame
    const tid = app.world.targetId ?? app.world.hoverId;
    const t = tid != null ? app.world.views.get(tid) : undefined;
    if (t && t.rig && t.s.id !== app.selfId && !((t.s.s ?? 0) & ST.DEAD)) {
      this.els.tframe.classList.remove('hidden');
      const elite = (t.s.s ?? 0) & ST.BOSS ? ' <span class="bad">(Boss)</span>' : (t.s.s ?? 0) & ST.ELITE ? ' <span style="color:#ffd43b">(Elite)</span>' : '';
      const html = `${escapeHtml(t.s.n ?? '')} <span class="muted">Lv ${t.s.lv ?? '?'}</span>${elite}`;
      if (this.els.tname.innerHTML !== html) this.els.tname.innerHTML = html;
      const pct = ((t.s.hp ?? 0) / (t.s.mhp || 1)) * 100;
      this.els.tbar.style.width = `${pct}%`;
      this.els.ttxt.textContent = `${t.s.hp ?? 0} / ${t.s.mhp ?? 0}`;
    } else this.els.tframe.classList.add('hidden');
    // match timer
    if (this.matchEndsAt) {
      const s = Math.max(0, Math.ceil((this.matchEndsAt - performance.now()) / 1000));
      this.els.mtimer.classList.remove('hidden');
      this.els.mtimer.textContent = `${this.matchLabel} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    } else this.els.mtimer.classList.add('hidden');
  }

  minimap() {
    if (this.minimapCtx) this.app.world.drawMinimap(this.minimapCtx, this.minimapCtx.canvas.width);
    this.els.meta.textContent = `${this.app.net.ping}ms`;
  }

  // ------------------------------------------------------------------ state refresh
  refreshChar() {
    const c = this.app.char;
    if (!c) return;
    const cls = CLASSES[c.cls];
    const potions = c.inventory.reduce((s, i) => s + (i?.slot === 'potion' ? i.qty ?? 1 : 0), 0);
    this.els.skillbar.innerHTML = cls.skills.map((id, i) => {
      const sk = SKILLS[id];
      return `<div class="slot" data-act="cast" data-arg="${i}" data-skill="${id}"><span class="key">${KEYS[i]}</span>${sk.icon}<span class="cost">${sk.mana}</span><div class="cd"></div></div>`;
    }).join('') + `<div class="slot" data-act="potion" data-skill="potion"><span class="key">1</span>🧪<span class="count">${potions}</span><div class="cd"></div></div>`;
    const need = xpToNext(c.level);
    this.els.xpfill.style.width = Number.isFinite(need) ? `${(c.xp / need) * 100}%` : '100%';
    this.els.xpfill.parentElement!.title = Number.isFinite(need) ? `Level ${c.level} — ${c.xp} / ${need} XP` : 'Max level';
    this.els.pts.textContent = String(c.unspent);
    this.els.pts.classList.toggle('hidden', c.unspent <= 0);
    if (this.els.tbtns && !this.els.tbtns.childElementCount) {
      const pos = [[0, 92], [62, 140], [100, 64], [150, 10]];
      this.els.tbtns.innerHTML = `<button class="tbtn atk" data-act="tattack">⚔️</button>` +
        cls.skills.map((id, i) => `<button class="tbtn" data-act="tcast" data-arg="${i}" data-slot="${i}" style="right:${pos[i][1]}px;bottom:${pos[i][0]}px">${SKILLS[id].icon}<div class="cd"></div></button>`).join('') +
        `<button class="tbtn" data-act="potion" style="right:150px;bottom:150px">🧪</button>`;
    }
    if (this.panel) this.renderPanel();
  }

  setZone() {
    const z = this.app.zone!;
    this.els.zname.innerHTML = `${escapeHtml(z.name)}${z.pvp ? '<span class="pvp">PvP</span>' : z.safe ? '<span class="good" style="font-size:11px;margin-left:6px">Sanctuary</span>' : ''}`;
    this.banner(z.name, z.pvp ? 'Hostile players may attack you here' : z.safe ? 'Sanctuary' : '');
  }

  refreshParty() {
    const p = this.app.party;
    this.els.pframes.innerHTML = p ? p.members.filter(m => m.name !== this.app.char?.name).map(m => `
      <div class="pf ${m.online ? '' : 'off'}"><div class="row"><b style="color:${CLASSES[m.cls].color}">${escapeHtml(m.name)}</b><span class="spacer"></span><span class="muted">${m.level}</span></div>
      <div class="bar"><div style="width:${m.online ? (m.hp / m.mhp) * 100 : 0}%"></div></div>
      <div class="muted" style="font-size:10px">${escapeHtml(m.zone)}${p.leader === m.name ? ' · 👑' : ''}</div></div>`).join('') : '';
    if (this.panel === 'party') this.renderPanel();
  }

  // ------------------------------------------------------------------ feedback
  toast(text: string, kind = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    this.els.toasts.appendChild(el);
    while (this.els.toasts.childElementCount > 5) this.els.toasts.firstChild!.remove();
    setTimeout(() => el.remove(), 3500);
  }

  banner(title: string, sub = '') {
    const el = document.createElement('div');
    el.className = 'banner';
    el.innerHTML = `${escapeHtml(title)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3100);
  }

  chat(ch: ChatChannel | 'err', from: string, text: string, to?: string) {
    const log = this.els.chatlog;
    const line = document.createElement('div');
    line.className = `m ch-${ch}`;
    const prefix = ch === 'party' ? '[Party] ' : ch === 'guild' ? '[Guild] ' : ch === 'world' ? '[World] ' : '';
    if (ch === 'whisper') {
      const outgoing = from === this.app.char?.name;
      if (!outgoing) this.lastWhisper = from;
      line.innerHTML = outgoing ? `To <span class="from" data-act="whisper" data-arg="${escapeHtml(to ?? '')}">[${escapeHtml(to ?? '')}]</span>: ${escapeHtml(text)}` : `<span class="from" data-act="whisper" data-arg="${escapeHtml(from)}">[${escapeHtml(from)}]</span> whispers: ${escapeHtml(text)}`;
    } else if (from) {
      line.innerHTML = `${prefix}<span class="from" data-act="whisper" data-arg="${escapeHtml(from)}">[${escapeHtml(from)}]</span>: ${escapeHtml(text)}`;
    } else line.textContent = prefix + text;
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
    log.appendChild(line);
    if (++this.chatLines > 150) { log.firstChild?.remove(); this.chatLines--; }
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  invite(text: string, onAccept: () => void, onDecline: () => void) {
    const host = this.els.modalhost;
    const el = document.createElement('div');
    el.className = 'card invite';
    el.innerHTML = `<div style="margin-bottom:12px">${escapeHtml(text)}</div><div class="row" style="justify-content:center"><button class="btn primary">Accept</button><button class="btn">Decline</button></div>`;
    const [a, d] = el.querySelectorAll('button');
    const done = () => el.remove();
    a.onclick = () => { done(); onAccept(); };
    d.onclick = () => { done(); onDecline(); };
    host.appendChild(el);
    setTimeout(done, 55_000);
  }

  showDeath(show: boolean, canRespawn: boolean) {
    let el = document.getElementById('death');
    if (!show) { el?.remove(); return; }
    if (el) return;
    el = document.createElement('div');
    el.id = 'death';
    el.className = 'death';
    el.innerHTML = `<h1>You have fallen</h1>${canRespawn ? '<button class="btn primary" data-act="respawn">Respawn</button>' : '<div class="muted">Waiting for the match to end…</div>'}`;
    this.root.appendChild(el);
  }

  // ------------------------------------------------------------------ chat commands
  private submitChat(raw: string) {
    const text = raw.trim();
    if (!text) return;
    const net = this.app.net;
    const say = (ch: ChatChannel, t: string, to?: string) => t && net.send({ t: 'chat', ch, text: t, to });
    if (!text.startsWith('/')) return say('say', text);
    const [cmd, ...rest] = text.slice(1).split(' ');
    const arg = rest.join(' ');
    switch (cmd.toLowerCase()) {
      case 's': case 'say': return say('say', arg);
      case 'y': case 'world': return say('world', arg);
      case 'p': case 'party': return say('party', arg);
      case 'g': case 'guild': return say('guild', arg);
      case 'w': case 'whisper': case 'tell': return say('whisper', rest.slice(1).join(' '), rest[0]);
      case 'r': case 'reply': return this.lastWhisper ? say('whisper', arg, this.lastWhisper) : this.chat('err', '', 'No one has whispered you.');
      case 'invite': return net.send({ t: 'party', op: 'invite', name: arg });
      case 'kick': return net.send({ t: 'party', op: 'kick', name: arg });
      case 'promote': return net.send({ t: 'party', op: 'promote', name: arg });
      case 'leave': return net.send({ t: 'party', op: 'leave' });
      case 'ginvite': return net.send({ t: 'guild', op: 'invite', name: arg });
      case 'gkick': return net.send({ t: 'guild', op: 'kick', name: arg });
      case 'gpromote': return net.send({ t: 'guild', op: 'promote', name: arg });
      case 'gdemote': return net.send({ t: 'guild', op: 'demote', name: arg });
      case 'gleave': return net.send({ t: 'guild', op: 'leave' });
      case 'gcreate': return net.send({ t: 'guild', op: 'create', tag: rest[0], name: rest.slice(1).join(' ') });
      case 'motd': return net.send({ t: 'guild', op: 'motd', text: arg });
      case 'queue': return net.send({ t: 'arena', op: 'queue', mode: arg === '2v2' ? '2v2' : '1v1' });
      case 'join': return net.send({ t: 'tourney', op: 'join' });
      case 'help': default:
        for (const l of [
          'Chat: /s say · /y world · /p party · /g guild · /w name msg · /r reply',
          'Party: /invite name · /kick name · /promote name · /leave',
          'Guild: /gcreate TAG Guild Name · /ginvite · /gkick · /gpromote · /gdemote · /gleave · /motd text',
          'PvP: /queue 1v1|2v2 · /join (tournament)',
        ]) this.chat('system', '', l);
    }
  }

  // ------------------------------------------------------------------ clicks
  private onClick(e: MouseEvent, right = false) {
    const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.act!, arg = el.dataset.arg ?? '';
    const net = this.app.net;
    const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
    switch (act) {
      case 'panel': this.toggle(arg as PanelId); break;
      case 'close': this.toggle(null); break;
      case 'logout': net.send({ t: 'logoutChar' }); break;
      case 'cast': this.app.castAtCursor(Number(arg)); break;
      case 'tcast': this.app.touchCast(Number(arg)); break;
      case 'tattack': this.app.touchAttack(); break;
      case 'potion': net.send({ t: 'potion' }); break;
      case 'respawn': net.send({ t: 'respawn' }); break;
      case 'alloc': net.send({ t: 'alloc', stat: arg as Stat }); break;
      case 'bag': {
        const idx = Number(arg);
        const it = this.app.char?.inventory[idx];
        if (!it) break;
        if ((right || e.shiftKey) && this.app.zone?.def === 'town') net.send({ t: 'sell', idx });
        else if (it.slot === 'potion') net.send({ t: 'potion' });
        else net.send({ t: 'equip', idx });
        this.tooltip.classList.add('hidden');
        break;
      }
      case 'unequip': net.send({ t: 'unequip', slot: arg as Slot }); this.tooltip.classList.add('hidden'); break;
      case 'buy': net.send({ t: 'buy', what: 'potion' }); break;
      case 'whisper': this.openChat(`/w ${arg} `); break;
      case 'pinvite': net.send({ t: 'party', op: 'invite', name: val('pin') }); break;
      case 'pleave': net.send({ t: 'party', op: 'leave' }); break;
      case 'pkick': net.send({ t: 'party', op: 'kick', name: arg }); break;
      case 'ppromote': net.send({ t: 'party', op: 'promote', name: arg }); break;
      case 'gcreate': net.send({ t: 'guild', op: 'create', name: val('gname'), tag: val('gtag') }); break;
      case 'ginvite': net.send({ t: 'guild', op: 'invite', name: val('gin') }); break;
      case 'gleave': if (confirm('Leave your guild?')) net.send({ t: 'guild', op: 'leave' }); break;
      case 'gkick': if (confirm(`Remove ${arg} from the guild?`)) net.send({ t: 'guild', op: 'kick', name: arg }); break;
      case 'gpromote': net.send({ t: 'guild', op: 'promote', name: arg }); break;
      case 'gdemote': net.send({ t: 'guild', op: 'demote', name: arg }); break;
      case 'gmotd': net.send({ t: 'guild', op: 'motd', text: val('gmotd') }); break;
      case 'queue': net.send({ t: 'arena', op: 'queue', mode: arg as '1v1' | '2v2' }); break;
      case 'unqueue': net.send({ t: 'arena', op: 'leave' }); break;
      case 'tjoin': net.send({ t: 'tourney', op: 'join' }); break;
      case 'tleave': net.send({ t: 'tourney', op: 'leave' }); break;
      case 'pvptab': this.pvpTab = arg as 'arena' | 'tourney'; this.renderPanel(); break;
      case 'raid': net.send({ t: 'raid', op: 'enter' }); this.toggle(null); break;
    }
  }

  private onHover(e: MouseEvent) {
    const el = (e.target as HTMLElement).closest('[data-act="bag"],[data-act="unequip"],[data-skill]') as HTMLElement | null;
    if (!el) return;
    let html = '';
    if (el.dataset.skill) {
      const id = el.dataset.skill;
      if (id === 'potion') html = `<div class="tn">Healing Draught</div>Restores 35% of your life. 8s cooldown.<div class="muted">Buy more from the Merchant in town.</div>`;
      else {
        const sk = SKILLS[id];
        html = `<div class="tn" style="color:${sk.color}">${sk.icon} ${sk.name}</div><div>${escapeHtml(sk.desc)}</div><div class="muted">${sk.mana} mana · ${sk.cd}s cooldown${sk.range ? ` · range ${sk.range}` : ''}</div>`;
      }
    } else {
      const c = this.app.char!;
      const it = el.dataset.act === 'bag' ? c.inventory[Number(el.dataset.arg)] : c.equipment[el.dataset.arg as Slot];
      if (!it) return;
      html = this.itemHtml(it, el.dataset.act === 'bag');
    }
    this.tooltip.innerHTML = html;
    this.tooltip.classList.remove('hidden');
    this.placeTooltip(e.clientX, e.clientY);
  }

  private placeTooltip(x: number, y: number) {
    const r = this.tooltip.getBoundingClientRect();
    this.tooltip.style.left = `${Math.min(innerWidth - r.width - 8, x + 14)}px`;
    this.tooltip.style.top = `${Math.max(8, Math.min(innerHeight - r.height - 8, y - r.height - 10))}px`;
  }

  private itemHtml(it: Item, inBag: boolean): string {
    const c = this.app.char!;
    const info = RARITY_INFO[it.rarity];
    const base = ITEM_BASES.find(b => b.id === it.base);
    const err = it.slot !== 'potion' ? canEquip(c, it) : null;
    const lines = itemTooltipLines(it).map(l => `<div class="${l.startsWith('+') ? 'aff' : ''}">${escapeHtml(l)}</div>`).join('');
    const slotName = it.slot === 'potion' ? 'Consumable' : SLOT_LABEL[it.slot as Slot];
    const classes = base?.classes ? ` · ${base.classes.map(k => CLASSES[k].name).join('/')}` : '';
    let cmp = '';
    if (inBag && it.slot !== 'potion') {
      const eq = c.equipment[it.slot as Slot];
      cmp = eq ? `<div class="muted" style="margin-top:6px">Equipped: <span style="color:${RARITY_INFO[eq.rarity].color}">${escapeHtml(eq.name)}</span></div>` : '';
    }
    const hint = inBag ? (it.slot === 'potion' ? 'Click to drink' : 'Click to equip') + (this.app.zone?.def === 'town' ? ' · Right-click to sell' : '') : 'Click to unequip';
    return `<div class="tn" style="color:${info.color}">${escapeHtml(it.name)}${it.qty && it.qty > 1 ? ` ×${it.qty}` : ''}</div>
      <div class="muted">${info.label} ${slotName}${classes} · ilvl ${it.level}</div>${lines}
      ${err ? `<div class="req">${escapeHtml(err)}</div>` : ''}${cmp}
      <div class="muted" style="margin-top:6px">Sell value: ${it.value * (it.qty ?? 1)}g · ${hint}</div>`;
  }

  // ------------------------------------------------------------------ panels
  toggle(id: PanelId) {
    this.panel = this.panel === id ? null : id;
    if (this.panel === 'pvp') { this.app.net.send({ t: 'arena', op: 'info' }); this.app.net.send({ t: 'tourney', op: 'info' }); }
    this.renderPanel();
  }

  renderPanel() {
    const host = this.els.panelhost;
    if (!this.panel) { host.innerHTML = ''; this.tooltip.classList.add('hidden'); return; }
    const c = this.app.char!;
    const s = this.app.stats!;
    const header = (t: string) => `<h2>${t}<button class="close" data-act="close">×</button></h2>`;
    let html = '';
    switch (this.panel) {
      case 'char': {
        const cls = CLASSES[c.cls];
        const statRow = (k: Stat, label: string) => `<div>${label}</div><b>${s[k]}</b><div>${c.unspent > 0 ? `<button class="btn small" data-act="alloc" data-arg="${k}">+</button>` : ''}</div>`;
        html = `${header(`${escapeHtml(c.name)} <span class="muted" style="font-size:14px;margin-left:8px">Level ${c.level} ${cls.name}</span>`)}
          <div class="row" style="align-items:flex-start;gap:24px;flex-wrap:wrap">
            <div style="min-width:200px;flex:1">
              <h3>Attributes ${c.unspent > 0 ? `<span class="good" style="font-size:13px">(${c.unspent} points)</span>` : ''}</h3>
              <div class="stat-grid">${statRow('str', 'Strength')}${statRow('int', 'Intellect')}${statRow('agi', 'Agility')}${statRow('vit', 'Vitality')}</div>
              <p class="muted" style="font-size:12px">${cls.name}s gain damage from <b>${cls.primary.toUpperCase()}</b>. Vitality adds life; Agility adds crit, armor and attack speed; Intellect adds mana and healing.</p>
            </div>
            <div style="min-width:200px;flex:1">
              <h3>Combat</h3>
              <div class="kv">
                <div>Life</div><div>${s.maxHp}</div><div>Mana</div><div>${s.maxMp}</div>
                <div>Damage</div><div>${s.dmgMin}–${s.dmgMax}</div><div>Armor</div><div>${s.armor}</div>
                <div>Critical chance</div><div>${(s.crit * 100).toFixed(1)}%</div><div>Attacks / sec</div><div>${s.atkSpeed.toFixed(2)}</div>
                <div>Move speed</div><div>${s.moveSpeed.toFixed(1)}</div><div>Life steal</div><div>${(s.lifeSteal * 100).toFixed(0)}%</div>
                <div>Cooldown reduction</div><div>${(s.cdr * 100).toFixed(0)}%</div>
              </div>
              <h3>Renown</h3>
              <div class="kv">
                <div>Gold</div><div style="color:var(--gold)">${c.gold}</div><div>Honor</div><div>${c.honor}</div>
                <div>PvP kills</div><div>${c.pvpKills}</div><div>Arena rating</div><div>${c.rating} (${c.arenaWins}W/${c.arenaLosses}L)</div>
                <div>Raid clears</div><div>${c.raidClears}</div><div>Titles</div><div>${c.titles.length ? c.titles.map(escapeHtml).join(', ') : '—'}</div>
              </div>
            </div>
          </div>`;
        break;
      }
      case 'inv': {
        const equip = SLOTS.map(slot => {
          const it = c.equipment[slot];
          return `<div class="islot ${it ? 'r-' + it.rarity : ''}" data-act="unequip" data-arg="${slot}"><span class="sl">${SLOT_LABEL[slot]}</span>${it ? itemIcon(it) : ''}</div>`;
        }).join('');
        const bag = c.inventory.map((it, i) => `<div class="islot ${it ? 'r-' + it.rarity : ''}" data-act="bag" data-arg="${i}">${it ? itemIcon(it) : ''}${it?.qty && it.qty > 1 ? `<span class="q">${it.qty}</span>` : ''}</div>`).join('');
        html = `${header('Inventory')}<div class="equip">${equip}</div><div class="bag">${bag}</div>
          <div class="row" style="margin-top:10px"><span style="color:var(--gold)">💰 ${c.gold} gold</span><span class="spacer"></span><span class="muted" style="font-size:12px">Click to equip · ${this.app.zone?.def === 'town' ? 'Right-click to sell' : 'Sell items at the Merchant in town'}</span></div>`;
        break;
      }
      case 'vendor': {
        const inTown = this.app.zone?.def === 'town';
        const bag = c.inventory.map((it, i) => `<div class="islot ${it ? 'r-' + it.rarity : ''}" data-act="bag" data-arg="${i}">${it ? itemIcon(it) : ''}${it?.qty && it.qty > 1 ? `<span class="q">${it.qty}</span>` : ''}</div>`).join('');
        html = `${header('Merchant Odalys')}
          <p class="muted">"Potions, provisions, and a fair price for whatever you drag back from the wilds."</p>
          <div class="row"><span style="font-size:26px">🧪</span><div><b>Healing Draught</b><div class="muted">Restores 35% life</div></div><span class="spacer"></span><button class="btn primary" data-act="buy" ${inTown ? '' : 'disabled'}>Buy (${POTION_PRICE}g)</button></div>
          <h3>Sell items <span class="muted" style="font-size:12px">(right-click or shift-click)</span></h3><div class="bag">${bag}</div>
          <div style="margin-top:10px;color:var(--gold)">💰 ${c.gold} gold</div>`;
        break;
      }
      case 'party': {
        const p = this.app.party;
        const leader = p && p.leader === c.name;
        html = `${header('Party')}
          ${p ? `<table class="list"><tr><th>Name</th><th>Class</th><th>Lv</th><th>Location</th><th></th></tr>${p.members.map(m => `<tr>
            <td><span class="online-dot ${m.online ? 'on' : ''}"></span>${escapeHtml(m.name)}${p.leader === m.name ? ' 👑' : ''}</td>
            <td style="color:${CLASSES[m.cls].color}">${CLASSES[m.cls].name}</td><td>${m.level}</td><td class="muted">${escapeHtml(m.zone)}</td>
            <td>${leader && m.name !== c.name ? `<button class="btn small" data-act="ppromote" data-arg="${escapeHtml(m.name)}">Lead</button> <button class="btn small danger" data-act="pkick" data-arg="${escapeHtml(m.name)}">Kick</button>` : ''}</td></tr>`).join('')}</table>
            <div class="row" style="margin-top:10px"><button class="btn danger" data-act="pleave">Leave party</button></div>` : '<p class="muted">You are not in a party. Parties of up to 5 share experience and gold, cannot harm each other, and enter raids together.</p>'}
          ${!p || leader ? `<h3>Invite</h3><div class="row"><input class="input" id="pin" placeholder="Character name" /><button class="btn primary" data-act="pinvite">Invite</button></div>` : ''}`;
        break;
      }
      case 'guild': {
        const g = this.app.guild;
        if (!g) {
          html = `${header('Guild')}<p class="muted">You are not in a guild. Found one for ${GUILD_COST} gold, or ask a guild officer for an invite.</p>
            <div class="col"><input class="input" id="gname" placeholder="Guild name (3-24 letters)" maxlength="24" /><input class="input" id="gtag" placeholder="Tag (2-5 chars)" maxlength="5" />
            <button class="btn primary" data-act="gcreate" ${c.gold < GUILD_COST ? 'disabled' : ''}>Found guild (${GUILD_COST}g)</button></div>`;
        } else {
          const me = g.members.find(m => m.id === c.id);
          const rank = me?.rank ?? 'member';
          const canInvite = rank !== 'member';
          html = `${header(`&lt;${escapeHtml(g.tag)}&gt; ${escapeHtml(g.name)}`)}
            <div class="muted" style="margin-bottom:8px">“${escapeHtml(g.motd)}”</div>
            <table class="list"><tr><th>Name</th><th>Rank</th><th>Class</th><th>Lv</th><th></th></tr>${g.members.map(m => `<tr>
              <td><span class="online-dot ${m.online ? 'on' : ''}"></span>${escapeHtml(m.name)}</td><td>${m.rank}</td>
              <td style="color:${CLASSES[m.cls].color}">${CLASSES[m.cls].name}</td><td>${m.level}</td>
              <td>${m.id !== c.id && rank === 'leader' ? `<button class="btn small" data-act="gpromote" data-arg="${escapeHtml(m.name)}">${m.rank === 'officer' ? 'Make leader' : 'Promote'}</button>${m.rank === 'officer' ? ` <button class="btn small" data-act="gdemote" data-arg="${escapeHtml(m.name)}">Demote</button>` : ''}` : ''}
              ${m.id !== c.id && (rank === 'leader' || (rank === 'officer' && m.rank === 'member')) ? ` <button class="btn small danger" data-act="gkick" data-arg="${escapeHtml(m.name)}">Kick</button>` : ''}</td></tr>`).join('')}</table>
            ${canInvite ? `<h3>Officer tools</h3><div class="row"><input class="input" id="gin" placeholder="Invite by name" /><button class="btn primary" data-act="ginvite">Invite</button></div>
              <div class="row" style="margin-top:6px"><input class="input" id="gmotd" placeholder="Message of the day" maxlength="200" /><button class="btn" data-act="gmotd">Set</button></div>` : ''}
            <div class="row" style="margin-top:10px"><span class="muted">Guild chat: /g message</span><span class="spacer"></span><button class="btn danger" data-act="gleave">Leave guild</button></div>`;
        }
        break;
      }
      case 'pvp': {
        const a = this.app.arena, t = this.app.tourney;
        const tabs = `<div class="tabs"><button class="btn ${this.pvpTab === 'arena' ? 'on' : ''}" data-act="pvptab" data-arg="arena">Arena</button><button class="btn ${this.pvpTab === 'tourney' ? 'on' : ''}" data-act="pvptab" data-arg="tourney">Tournament</button></div>`;
        if (this.pvpTab === 'arena') {
          html = `${header('Proving Grounds')}${tabs}
            <div class="row" style="gap:20px;flex-wrap:wrap;align-items:flex-start">
              <div style="flex:1;min-width:220px">
                <div class="kv"><div>Rating</div><b>${a?.rating ?? c.rating}</b><div>Record</div><div>${a?.wins ?? 0}W / ${a?.losses ?? 0}L</div></div>
                <p class="muted" style="font-size:12px">Ranked matches use Elo rating. Life and mana are fully restored and nothing is lost on defeat. 3 minute limit.</p>
                ${a?.state === 'queued' ? `<p>Searching for a ${a.mode} match…</p><button class="btn" data-act="unqueue">Leave queue</button>` : a?.state === 'match' ? '<p class="good">Match in progress!</p>' :
                  `<div class="row"><button class="btn primary" data-act="queue" data-arg="1v1">Queue 1v1</button><button class="btn primary" data-act="queue" data-arg="2v2">Queue 2v2</button></div>`}
              </div>
              <div style="flex:1;min-width:220px"><h3 style="margin-top:0">Ladder</h3>
                <table class="list"><tr><th>#</th><th>Name</th><th>Rating</th><th>W/L</th></tr>${(a?.ladder ?? []).map((l, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(l.name)}</td><td>${l.rating}</td><td>${l.wins}/${l.losses}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No ranked matches yet.</td></tr>'}</table>
              </div>
            </div>`;
        } else {
          const status = !t ? '' : t.state === 'signup' ? `<p class="good">Signups open — closes in ${t.startsIn}s. ${t.entrants.length} entrant(s).</p>${t.joined ? '<button class="btn" data-act="tleave">Withdraw</button>' : '<button class="btn primary" data-act="tjoin">Join tournament</button>'}`
            : t.state === 'running' ? '<p class="good">The tournament is under way!</p>'
            : `<p class="muted">Next tournament signups open in ${Math.max(0, t.nextIn ?? 0)}s.</p>${t.champion ? `<p>Last champion: <b style="color:var(--gold)">${escapeHtml(t.champion)}</b></p>` : ''}`;
          const bracket = t && t.rounds.length ? `<div class="bracket">${t.rounds.map((r, i) => `<div class="round"><div class="muted" style="font-size:11px">Round ${i + 1}</div>${r.map(b => `<div class="bout"><div class="${b.winner === b.a ? 'w' : ''}">${escapeHtml(b.a)}</div><div class="${b.winner && b.winner === b.b ? 'w' : ''}">${b.b ? escapeHtml(b.b) : '<span class="muted">bye</span>'}</div></div>`).join('')}</div>`).join('')}</div>` : '';
          html = `${header(t ? escapeHtml(t.name) : 'Tournament')}${tabs}
            <p class="muted" style="font-size:12px">Single-elimination 1v1 brackets run automatically on a schedule. The champion earns gold, honor and the <b>Champion</b> title.</p>
            ${status}${bracket}${t && t.entrants.length && t.state === 'signup' ? `<div class="muted">Entrants: ${t.entrants.map(escapeHtml).join(', ')}</div>` : ''}`;
        }
        break;
      }
      case 'raid': {
        const def = ZONES.raid;
        const inTown = this.app.zone?.def === 'town';
        html = `${header('Ember Sanctum')}
          <p>Deep beneath the ashlands, <b style="color:#ff922b">Vorgath, the Ember Wyrm</b> stirs. Gather a party of 3–5 heroes (level ${def.minLevel}+) and descend.</p>
          <ul class="muted" style="font-size:13px;padding-left:18px">
            <li><b>Flame Breath</b> — a line of fire toward its target. Step aside.</li>
            <li><b>Meteor Rain</b> — burning circles under every hero. Keep moving.</li>
            <li><b>Brood Call</b> — at 66% and 33% life it summons whelps.</li>
            <li><b>Inferno Pulse</b> — below 33% it erupts around itself. Run!</li>
            <li>After 4 minutes it becomes <b>enraged</b>.</li>
          </ul>
          <p class="muted">Everyone present receives personal rare/legendary loot and the <b>Wyrmslayer</b> title. Party members join the same instance.</p>
          <button class="btn primary" data-act="raid" ${inTown && c.level >= def.minLevel ? '' : 'disabled'}>Enter the Sanctum</button>
          ${!inTown ? '<span class="muted" style="margin-left:8px">Speak to the Gatewarden in town.</span>' : c.level < def.minLevel ? `<span class="bad" style="margin-left:8px">Requires level ${def.minLevel}.</span>` : ''}`;
        break;
      }
      case 'help': {
        const touch = matchMedia('(pointer: coarse)').matches;
        html = `${header('How to play')}
          ${touch ? `<p><b>Touch:</b> left stick to move, ⚔️ to attack the nearest enemy, skill buttons cast at the nearest enemy (or ahead). Tap the ground to walk, tap loot to pick it up, tap NPCs to talk.</p>` : `
          <div class="kv">
            <div>Move / attack / loot</div><div>Left-click (hold to keep walking)</div>
            <div>Skills</div><div>Q W E R (aim with the mouse) · right-click = Q</div>
            <div>Potion</div><div>1 or Space</div>
            <div>Walk</div><div>Arrow keys</div>
            <div>Panels</div><div>C character · I bag · P party · G guild · K PvP · H help</div>
            <div>Chat</div><div>Enter (type /help for commands)</div>
            <div>Zoom</div><div>Mouse wheel</div>
          </div>`}
          <h3>The world</h3>
          <p class="muted" style="font-size:13px"><b>Haven's Rest</b> is a sanctuary: the Merchant sells potions and buys loot, the Battlemaster runs the arena, the Registrar founds guilds and the Gatewarden opens the raid.
          East lies the <b>Whispering Wilds</b> (levels 1-12). South lies the <b>Ashen Frontier</b> (12+), where open-world PvP is enabled and the best loot drops.
          Each level grants 5 attribute points. Monsters drop Magic, Rare and Legendary gear with random affixes.</p>`;
        break;
      }
    }
    host.innerHTML = `<div class="panel ${this.panel === 'pvp' || this.panel === 'guild' ? 'wide' : ''}">${html}</div>`;
  }
}
