import './style.css';
import {
  CLASSES, CLASS_IDS, SKILLS, ST,
  type ArenaInfo, type CharSummary, type CharacterData, type ClassId, type DerivedStats, type GuildInfo, type PartyInfo,
  type S2C, type SelfState, type TourneyInfo, type ZoneInfo,
} from '@mb/shared';
import { Net, defaultServerUrl } from './net';
import { World, escapeHtml, type View } from './world';
import { Hud } from './hud';

export class App {
  net = new Net();
  world: World;
  hud: Hud;
  user = '';
  chars: CharSummary[] = [];
  char: CharacterData | null = null;
  stats: DerivedStats | null = null;
  zone: ZoneInfo | null = null;
  me: SelfState | null = null;
  selfId = 0;
  party: PartyInfo | null = null;
  guild: GuildInfo | null = null;
  arena: ArenaInfo | null = null;
  tourney: TourneyInfo | null = null;
  inWorld = false;
  private screen: HTMLDivElement | null = null;
  private cursor = { x: innerWidth / 2, y: innerHeight / 2 };
  private holding = false;
  private lastMoveSent = 0;
  private keysDir = new Set<string>();
  private pendingNpc: View | null = null;
  private selectedClass: ClassId = 'arcanist';
  private lastMinimap = 0;
  private joy = { active: false, id: -1, cx: 0, cy: 0, dx: 0, dz: 0, lastSent: 0 };

  constructor() {
    this.world = new World(document.getElementById('gl') as HTMLCanvasElement, document.getElementById('overlay')!);
    this.hud = new Hud(this);
    this.net.on(m => this.onMessage(m));
    this.net.onClose = () => { this.leaveWorld(); this.showLogin('Disconnected from the server.'); };
    this.bindInput();
    this.showLogin();
    let last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      if (this.inWorld) {
        this.tickInput();
        this.world.frame(dt);
        this.hud.frame();
        if (t - this.lastMinimap > 200) { this.lastMinimap = t; this.hud.minimap(); }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------ screens
  private setScreen(html: string) {
    this.screen?.remove();
    const el = document.createElement('div');
    el.className = 'screen';
    el.innerHTML = html;
    document.body.appendChild(el);
    this.screen = el;
    return el;
  }

  private showLogin(error = '') {
    const el = this.setScreen(`
      <div>
        <h1 class="logo">Magic <span>&amp;</span> Beast</h1>
        <div class="tagline">An Action Fantasy MMORPG</div>
        <div class="card login-card col">
          <input class="input" id="user" placeholder="Username" autocomplete="username" maxlength="16" value="${escapeHtml(localStorage.getItem('mb.user') ?? '')}" />
          <input class="input" id="pass" type="password" placeholder="Password" autocomplete="current-password" maxlength="128" />
          <div class="err-line" id="err">${escapeHtml(error)}</div>
          <div class="row"><button class="btn primary" id="login" style="flex:1">Log in</button><button class="btn" id="register" style="flex:1">Create account</button></div>
          <details class="muted" style="font-size:12px"><summary>Server</summary><input class="input" id="server" style="margin-top:6px" value="${escapeHtml(defaultServerUrl())}" /></details>
        </div>
      </div>`);
    const $ = (id: string) => el.querySelector('#' + id) as HTMLInputElement;
    const go = async (register: boolean) => {
      const user = $('user').value.trim(), pass = $('pass').value;
      if (!user || !pass) { $('err').textContent = 'Enter a username and password.'; return; }
      $('err').textContent = 'Connecting…';
      const url = $('server').value.trim();
      if (url !== defaultServerUrl()) localStorage.setItem('mb.server', url);
      try {
        await this.net.connect(url);
      } catch (e) { $('err').textContent = (e as Error).message; return; }
      localStorage.setItem('mb.user', user);
      this.net.send({ t: register ? 'register' : 'login', user, pass });
    };
    $('login').onclick = () => go(false);
    $('register').onclick = () => go(true);
    $('pass').onkeydown = e => { if (e.key === 'Enter') go(false); };
    ($('user').value ? $('pass') : $('user')).focus();
  }

  private showChars() {
    const classCards = CLASS_IDS.map(id => {
      const c = CLASSES[id];
      return `<div class="class-card ${id === this.selectedClass ? 'sel' : ''}" data-cls="${id}">
        <h4 style="color:${c.color}">${c.name}</h4><div class="muted" style="font-size:12px">${c.role}</div>
        <div style="font-size:12px;margin-top:4px">${c.lore}</div>
        <div class="skills">${c.skills.map(s => `${SKILLS[s].icon} ${SKILLS[s].name}`).join(' · ')}</div></div>`;
    }).join('');
    const el = this.setScreen(`
      <div class="chars-wrap col">
        <h1 class="logo" style="font-size:40px">Magic <span>&amp;</span> Beast</h1>
        <div class="card">
          <div class="row"><h3 class="title" style="margin:0">Your heroes</h3><span class="spacer"></span><span class="muted">${escapeHtml(this.user)}</span><button class="btn small" id="signout">Sign out</button></div>
          <div class="char-list" style="margin-top:10px">${this.chars.map(c => `
            <div class="char-card" data-id="${c.id}">
              <div class="title" style="font-size:18px;color:${CLASSES[c.cls].color}">${escapeHtml(c.name)}</div>
              <div class="muted">Level ${c.level} ${CLASSES[c.cls].name}</div>
              <div class="row" style="margin-top:8px"><button class="btn primary small" data-play="${c.id}">Enter world</button><span class="spacer"></span><button class="btn danger small" data-del="${c.id}">Delete</button></div>
            </div>`).join('') || '<div class="muted">No heroes yet. Create one below.</div>'}</div>
        </div>
        ${this.chars.length < 4 ? `<div class="card col">
          <h3 class="title" style="margin:0">Create a hero</h3>
          <div class="class-grid">${classCards}</div>
          <div class="row"><input class="input" id="cname" placeholder="Hero name" maxlength="16" style="max-width:260px" /><button class="btn primary" id="create">Create</button><span class="err-line" id="err"></span></div>
        </div>` : ''}
      </div>`);
    el.querySelectorAll<HTMLElement>('[data-play]').forEach(b => (b.onclick = () => this.net.send({ t: 'selectChar', id: b.dataset.play! })));
    el.querySelectorAll<HTMLElement>('.char-card').forEach(b => (b.ondblclick = () => this.net.send({ t: 'selectChar', id: b.dataset.id! })));
    el.querySelectorAll<HTMLElement>('[data-del]').forEach(b => (b.onclick = e => {
      e.stopPropagation();
      const c = this.chars.find(x => x.id === b.dataset.del);
      if (c && prompt(`Type ${c.name} to permanently delete this hero.`) === c.name) this.net.send({ t: 'deleteChar', id: c.id });
    }));
    el.querySelectorAll<HTMLElement>('[data-cls]').forEach(b => (b.onclick = () => {
      this.selectedClass = b.dataset.cls as ClassId;
      el.querySelectorAll('[data-cls]').forEach(x => x.classList.toggle('sel', x === b));
    }));
    const create = el.querySelector('#create') as HTMLButtonElement | null;
    const name = el.querySelector('#cname') as HTMLInputElement | null;
    if (create && name) {
      create.onclick = () => this.net.send({ t: 'createChar', name: name.value.trim(), cls: this.selectedClass });
      name.onkeydown = e => { if (e.key === 'Enter') create.click(); };
    }
    (el.querySelector('#signout') as HTMLElement).onclick = () => { this.net.close(); this.showLogin(); };
  }

  private screenError(msg: string) {
    const err = this.screen?.querySelector('#err');
    if (err) err.textContent = msg;
  }

  private leaveWorld() {
    this.inWorld = false;
    this.world.clearEntities();
    this.hud.root.innerHTML = '';
    this.hud.panel = null;
    this.hud.matchEndsAt = 0;
    this.party = null;
    document.getElementById('death')?.remove();
  }

  // ------------------------------------------------------------------ network
  private onMessage(m: S2C) {
    switch (m.t) {
      case 'err':
        if (this.inWorld) this.hud.chat('err', '', m.msg); else this.screenError(m.msg);
        break;
      case 'auth': this.user = m.user; this.chars = m.chars; this.showChars(); break;
      case 'chars':
        this.chars = m.chars;
        if (this.inWorld) this.leaveWorld();
        this.showChars();
        break;
      case 'enter': {
        const first = !this.inWorld;
        this.char = m.char; this.stats = m.stats; this.zone = m.zone; this.selfId = m.you;
        if (first) {
          this.screen?.remove(); this.screen = null;
          this.inWorld = true;
          this.hud.build();
        } else this.hud.refreshChar();
        this.world.loadZone(m.zone, m.you);
        this.world.targetId = null;
        this.pendingNpc = null;
        this.hud.setZone();
        this.hud.showDeath(false, true);
        if (this.hud.panel) this.hud.renderPanel();
        break;
      }
      case 'snap': {
        this.me = m.me;
        this.world.targetId = m.me.target ?? (this.world.targetId != null && this.world.views.get(this.world.targetId)?.s.k === 'npc' ? this.world.targetId : null);
        this.world.applySnap(m.ents, m.fx);
        const self = this.world.views.get(this.selfId);
        if (self) {
          const dead = !!((self.s.s ?? 0) & ST.DEAD);
          this.hud.showDeath(dead, this.zone?.def !== 'arena');
          this.world.myTeam = self.s.tm ?? 0;
        }
        break;
      }
      case 'char': {
        const lvlUp = this.char && m.char.level > this.char.level;
        this.char = m.char; this.stats = m.stats;
        if (this.inWorld) this.hud.refreshChar();
        if (lvlUp) this.hud.banner(`Level ${m.char.level}`, '+5 attribute points — press C');
        break;
      }
      case 'chat': if (this.inWorld) this.hud.chat(m.ch, m.from, m.text, m.to); break;
      case 'toast': if (this.inWorld) this.hud.toast(m.text, m.kind); break;
      case 'party':
        this.party = m.party;
        this.world.partyNames = new Set(m.party?.members.map(x => x.name) ?? []);
        if (this.inWorld) this.hud.refreshParty();
        break;
      case 'partyInvite':
        this.hud.invite(`${m.from} invites you to join their party.`, () => this.net.send({ t: 'party', op: 'accept' }), () => this.net.send({ t: 'party', op: 'decline' }));
        break;
      case 'guild':
        this.guild = m.guild;
        this.world.guildTag = m.guild?.tag;
        if (this.hud.panel === 'guild') this.hud.renderPanel();
        break;
      case 'guildInvite':
        this.hud.invite(`${m.from} invites you to join the guild ${m.guild}.`, () => this.net.send({ t: 'guild', op: 'accept' }), () => this.net.send({ t: 'guild', op: 'decline' }));
        break;
      case 'arena': this.arena = m.info; if (this.hud.panel === 'pvp') this.hud.renderPanel(); break;
      case 'tourney': {
        const prev = this.tourney?.state;
        this.tourney = m.info;
        if (this.hud.panel === 'pvp') this.hud.renderPanel();
        if (prev && prev !== 'signup' && m.info.state === 'signup' && this.inWorld) this.hud.toast(`${m.info.name}: signups are open! Press K.`, 'good');
        break;
      }
      case 'match':
        if (m.state === 'countdown') { if (this.hud.panel) this.hud.toggle(null); this.hud.banner(m.tourney ? 'Tournament Match' : 'Arena Match', `Begins in ${m.secs}s`); this.hud.matchEndsAt = performance.now() + (m.secs ?? 5) * 1000; this.hud.matchLabel = 'Starting in'; }
        if (m.state === 'fight') { this.hud.banner('FIGHT!'); this.hud.matchEndsAt = performance.now() + (m.secs ?? 180) * 1000; this.hud.matchLabel = ''; }
        if (m.state === 'end') {
          this.hud.matchEndsAt = 0;
          const title = m.result === 'win' ? 'Victory' : m.result === 'loss' ? 'Defeat' : 'Draw';
          this.hud.banner(title, m.ratingDelta !== undefined ? `Rating ${m.ratingDelta >= 0 ? '+' : ''}${m.ratingDelta}` : '');
        }
        break;
    }
  }

  // ------------------------------------------------------------------ actions
  private cursorWorld() { return this.world.groundPoint(this.cursor.x, this.cursor.y); }

  castAtCursor(slot: number) {
    const p = this.cursorWorld();
    if (!p) return;
    const hover = this.world.hoverId != null ? this.world.views.get(this.world.hoverId) : undefined;
    const target = hover?.hostile ? hover : this.world.targetId != null ? this.world.views.get(this.world.targetId) : undefined;
    const sk = this.char ? SKILLS[CLASSES[this.char.cls].skills[slot]] : undefined;
    // Single-target skills snap to the hovered enemy.
    if (sk?.kind === 'strike' && target) this.net.send({ t: 'cast', slot, x: target.x, z: target.z, id: target.s.id });
    else this.net.send({ t: 'cast', slot, x: p.x, z: p.z, id: hover?.hostile ? hover.s.id : undefined });
  }

  touchCast(slot: number) {
    const me = this.world.views.get(this.selfId);
    if (!me || !this.char) return;
    const sk = SKILLS[CLASSES[this.char.cls].skills[slot]];
    const t = this.world.nearestHostile(Math.max(8, sk.range + 2));
    if (t) this.net.send({ t: 'cast', slot, x: t.x, z: t.z, id: t.s.id });
    else {
      const d = sk.kind === 'blink' || sk.kind === 'dash' ? sk.range : 5;
      this.net.send({ t: 'cast', slot, x: me.x + Math.sin(me.f) * d, z: me.z + Math.cos(me.f) * d });
    }
  }

  touchAttack() {
    const t = this.world.nearestHostile(16);
    if (t) this.net.send({ t: 'attack', id: t.s.id });
    else this.hud.toast('No enemies nearby.', 'bad');
  }

  private interact(sx: number, sy: number) {
    // Loot labels are DOM elements handled separately; here we pick 3D entities.
    const v = this.world.pickEntity(sx, sy, v => (v.hostile && !!v.rig && !((v.s.s ?? 0) & ST.DEAD)) || v.s.k === 'npc' || v.s.k === 'l');
    if (v) {
      if (v.hostile) { this.net.send({ t: 'attack', id: v.s.id }); this.world.targetId = v.s.id; return true; }
      if (v.s.k === 'l') { this.net.send({ t: 'pickup', id: v.s.id }); return true; }
      if (v.s.k === 'npc') {
        this.world.targetId = v.s.id;
        const me = this.world.views.get(this.selfId);
        if (me && Math.hypot(me.x - v.x, me.z - v.z) < 5) this.openNpc(v);
        else { this.pendingNpc = v; this.net.send({ t: 'move', x: v.x, z: v.z + 2 }); }
        return true;
      }
    }
    return false;
  }

  private openNpc(v: View) {
    this.pendingNpc = null;
    const role = v.s.c;
    const panel = role === 'vendor' ? 'vendor' : role === 'arena' ? 'pvp' : role === 'guild' ? 'guild' : role === 'raid' ? 'raid' : null;
    if (panel) { this.hud.panel = null; this.hud.toggle(panel); }
  }

  private moveTo(sx: number, sy: number, marker: boolean) {
    const p = this.world.groundPoint(sx, sy);
    if (!p) return;
    this.net.send({ t: 'move', x: p.x, z: p.z });
    this.pendingNpc = null;
    if (marker) this.world.showClick(p.x, p.z);
    this.lastMoveSent = performance.now();
  }

  // ------------------------------------------------------------------ input
  private bindInput() {
    const canvas = document.getElementById('gl')!;
    const overlay = document.getElementById('overlay')!;
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    // loot labels are clickable
    overlay.addEventListener('pointerdown', e => {
      const id = (e.target as HTMLElement).dataset?.loot;
      if (id) { e.stopPropagation(); this.net.send({ t: 'pickup', id: Number(id) }); }
    });
    canvas.addEventListener('pointerdown', e => {
      if (!this.inWorld) return;
      this.cursor = { x: e.clientX, y: e.clientY };
      if (e.pointerType === 'touch' && this.joy.active && e.pointerId === this.joy.id) return;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (e.button === 2) { this.castAtCursor(0); return; }
      if (e.button !== 0) return;
      if (this.interact(e.clientX, e.clientY)) return;
      this.holding = e.pointerType !== 'touch';
      this.moveTo(e.clientX, e.clientY, true);
    });
    addEventListener('pointermove', e => {
      if (e.pointerType !== 'touch') this.cursor = { x: e.clientX, y: e.clientY };
    });
    addEventListener('pointerup', () => { this.holding = false; });
    canvas.addEventListener('wheel', e => { this.world.zoom = Math.max(0.55, Math.min(1.6, this.world.zoom * (e.deltaY > 0 ? 1.08 : 0.92))); }, { passive: true });

    addEventListener('keydown', e => {
      if (!this.inWorld) return;
      if (this.hud.chatOpen) return;
      const k = e.key.toLowerCase();
      if (k === 'enter') { e.preventDefault(); this.hud.openChat(); return; }
      if (k === '/') { e.preventDefault(); this.hud.openChat('/'); return; }
      if (e.repeat && !['q', 'w', 'e', 'r'].includes(k)) return;
      const idx = ['q', 'w', 'e', 'r'].indexOf(k);
      if (idx >= 0) { this.castAtCursor(idx); return; }
      if (k === '1' || k === ' ') { e.preventDefault(); this.net.send({ t: 'potion' }); return; }
      if (k.startsWith('arrow')) { e.preventDefault(); this.keysDir.add(k); this.sendKeyDir(); return; }
      const panels: Record<string, Parameters<Hud['toggle']>[0]> = { c: 'char', i: 'inv', b: 'inv', p: 'party', g: 'guild', k: 'pvp', h: 'help' };
      if (panels[k]) { this.hud.toggle(panels[k]); return; }
      if (k === 'v' && this.zone?.def === 'town') { this.hud.toggle('vendor'); return; }
      if (k === 'escape') { if (this.hud.panel) this.hud.toggle(null); else { this.world.targetId = null; this.net.send({ t: 'stop' }); } }
    });
    addEventListener('keyup', e => {
      const k = e.key.toLowerCase();
      if (k.startsWith('arrow') && this.keysDir.delete(k)) this.sendKeyDir();
    });
    addEventListener('blur', () => { if (this.keysDir.size) { this.keysDir.clear(); this.sendKeyDir(); } this.holding = false; });

    // Touch joystick (bound lazily because the HUD is rebuilt on entering the world).
    addEventListener('pointerdown', e => {
      const joy = document.getElementById('joy');
      if (!joy || e.pointerType !== 'touch' || this.joy.active) return;
      const r = joy.getBoundingClientRect();
      if (e.clientX < r.left - 30 || e.clientX > r.right + 30 || e.clientY < r.top - 30 || e.clientY > r.bottom + 30) return;
      this.joy = { ...this.joy, active: true, id: e.pointerId, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      this.updateJoy(e.clientX, e.clientY);
    }, true);
    addEventListener('pointermove', e => { if (this.joy.active && e.pointerId === this.joy.id) this.updateJoy(e.clientX, e.clientY); });
    const endJoy = (e: PointerEvent) => {
      if (!this.joy.active || e.pointerId !== this.joy.id) return;
      this.joy.active = false; this.joy.dx = this.joy.dz = 0;
      const knob = document.getElementById('knob');
      if (knob) knob.style.transform = '';
      this.net.send({ t: 'moveDir', dx: 0, dz: 0 });
    };
    addEventListener('pointerup', endJoy);
    addEventListener('pointercancel', endJoy);
  }

  private updateJoy(x: number, y: number) {
    let dx = x - this.joy.cx, dy = y - this.joy.cy;
    const l = Math.hypot(dx, dy), max = 50;
    if (l > max) { dx = (dx / l) * max; dy = (dy / l) * max; }
    const knob = document.getElementById('knob');
    if (knob) knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // Screen up maps to world -z (camera looks toward -z).
    this.joy.dx = l > 8 ? dx / max : 0;
    this.joy.dz = l > 8 ? dy / max : 0;
    const now = performance.now();
    if (now - this.joy.lastSent > 90) { this.joy.lastSent = now; this.net.send({ t: 'moveDir', dx: this.joy.dx, dz: this.joy.dz }); }
  }

  private sendKeyDir() {
    let dx = 0, dz = 0;
    if (this.keysDir.has('arrowleft')) dx -= 1;
    if (this.keysDir.has('arrowright')) dx += 1;
    if (this.keysDir.has('arrowup')) dz -= 1;
    if (this.keysDir.has('arrowdown')) dz += 1;
    this.net.send({ t: 'moveDir', dx, dz });
  }

  private tickInput() {
    // hover detection
    const v = this.world.pickEntity(this.cursor.x, this.cursor.y, v => !!v.rig && v.s.id !== this.selfId && !((v.s.s ?? 0) & ST.DEAD));
    this.world.hoverId = v?.s.id ?? null;
    document.body.style.cursor = v?.hostile ? 'crosshair' : v?.s.k === 'npc' ? 'help' : '';
    if (this.holding && performance.now() - this.lastMoveSent > 140) this.moveTo(this.cursor.x, this.cursor.y, false);
    if (this.pendingNpc) {
      const me = this.world.views.get(this.selfId);
      const npc = this.world.views.get(this.pendingNpc.s.id);
      if (me && npc && Math.hypot(me.x - npc.x, me.z - npc.z) < 4) this.openNpc(npc);
    }
  }
}

new App();
