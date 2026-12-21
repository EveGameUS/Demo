// Three.js scene: terrain, entities, interpolation, effects, overhead labels and minimap.
import * as THREE from 'three';
import {
  CLASSES, MONSTERS, RARITY_INFO, SKILLS, ST, ZONES, mulberry32, zoneObstacles,
  type EntSnap, type FxEvent, type Obstacle, type ZoneInfo,
} from '@mb/shared';
import { buildHero, buildLoot, buildMonster, buildNpc, buildObstacle, buildPortal, mat, type Rig } from './models';

export interface View {
  s: EntSnap;
  obj: THREE.Object3D;
  rig?: Rig;
  x: number; z: number; f: number;
  label?: HTMLDivElement;
  hpFill?: HTMLDivElement;
  lastAnim: number;
  attackT: number;
  deathT: number;
  walkT: number;
  hostile: boolean;
  friendly: boolean;
  seen: number;
}

interface Floater { el: HTMLDivElement; x: number; y: number; z: number; t: number; life: number }
interface Boom { mesh: THREE.Mesh; t: number; life: number; r: number }

const THEMES: Record<string, { sky: string; fog: [number, number]; ground: string[]; sun: string; hemi: [string, string]; sunI: number }> = {
  town: { sky: '#9cc9e8', fog: [50, 120], ground: ['#5c8a3a', '#6b9a45', '#4f7a31', '#7aa652'], sun: '#fff4d6', hemi: ['#cfe8ff', '#4a5a2a'], sunI: 2.4 },
  forest: { sky: '#6f8f7a', fog: [42, 105], ground: ['#2f5a24', '#3a6b2c', '#24481c', '#4b7a35'], sun: '#ffe9b0', hemi: ['#b8d8c0', '#223318'], sunI: 1.9 },
  ash: { sky: '#6b5e57', fog: [42, 100], ground: ['#5a534d', '#665d55', '#4b4540', '#6e5846'], sun: '#ffd2a0', hemi: ['#e0c8b0', '#3a302a'], sunI: 2.1 },
  lava: { sky: '#3a1d14', fog: [45, 110], ground: ['#4a3e38', '#564840', '#3e3430', '#5e4a3e'], sun: '#ffd0a8', hemi: ['#ffc0a0', '#2a1810'], sunI: 2.3 },
  arena: { sky: '#c9b48a', fog: [40, 100], ground: ['#c2a878', '#b39a6c', '#cdb487', '#a88f62'], sun: '#fff2d0', hemi: ['#fff', '#6b5a3a'], sunI: 2.4 },
};

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  views = new Map<number, View>();
  zone: ZoneInfo | null = null;
  obstacles: Obstacle[] = [];
  me = 0;
  myTeam = 0;
  partyNames = new Set<string>();
  guildTag: string | undefined;
  hoverId: number | null = null;
  targetId: number | null = null;
  zoom = 1;
  private zoneRoot = new THREE.Group();
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private floaters: Floater[] = [];
  private booms: Boom[] = [];
  private clickMarker: THREE.Mesh;
  private clickT = 0;
  private selRing: THREE.Mesh;
  private groundTex: HTMLCanvasElement | null = null;
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private time = 0;
  private lowSpec: boolean;
  camShake = 0;

  constructor(private canvas: HTMLCanvasElement, private overlay: HTMLElement) {
    this.lowSpec = matchMedia('(pointer: coarse)').matches;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !this.lowSpec, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.lowSpec ? 1.5 : 2));
    this.renderer.shadowMap.enabled = !this.lowSpec;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.5, 300);
    this.hemi = new THREE.HemisphereLight('#fff', '#444', 1.2);
    this.sun = new THREE.DirectionalLight('#fff', 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -30; sc.right = 30; sc.top = 30; sc.bottom = -30; sc.near = 1; sc.far = 120;
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.zoneRoot);

    this.clickMarker = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.45, 20), new THREE.MeshBasicMaterial({ color: '#8ce99a', transparent: true, depthWrite: false }));
    this.clickMarker.rotation.x = -Math.PI / 2;
    this.clickMarker.visible = false;
    this.scene.add(this.clickMarker);
    this.selRing = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.05, 32), new THREE.MeshBasicMaterial({ color: '#ff6b6b', transparent: true, opacity: 0.85, depthWrite: false }));
    this.selRing.rotation.x = -Math.PI / 2;
    this.selRing.visible = false;
    this.scene.add(this.selRing);
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ zone
  loadZone(info: ZoneInfo, me: number) {
    this.clearEntities();
    this.zone = info;
    this.me = me;
    this.zoneRoot.clear();
    const theme = THEMES[info.theme] ?? THEMES.forest;
    this.scene.background = new THREE.Color(theme.sky);
    this.scene.fog = new THREE.Fog(theme.sky, theme.fog[0], theme.fog[1]);
    this.hemi.color.set(theme.hemi[0]); this.hemi.groundColor.set(theme.hemi[1]);
    this.sun.color.set(theme.sun); this.sun.intensity = theme.sunI;
    this.hemi.intensity = 1.25;

    const def = ZONES[info.def];
    this.obstacles = def ? zoneObstacles(def) : [];
    // Ground with a procedurally painted texture.
    this.groundTex = paintGround(info, theme.ground, this.obstacles);
    const tex = new THREE.CanvasTexture(this.groundTex);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const pad = 60;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(info.w, info.h), new THREE.MeshStandardMaterial({ map: tex, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(info.w / 2, 0, info.h / 2);
    ground.receiveShadow = true;
    this.zoneRoot.add(ground);
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(info.w + pad * 2, info.h + pad * 2), mat(new THREE.Color(theme.ground[2]).multiplyScalar(0.6).getStyle()));
    outer.rotation.x = -Math.PI / 2;
    outer.position.set(info.w / 2, -0.05, info.h / 2);
    this.zoneRoot.add(outer);

    const rng = mulberry32(info.seed + 99);
    for (const o of this.obstacles) this.zoneRoot.add(buildObstacle(o, info.theme, rng()));
    this.decorate(info, rng);
  }

  private decorate(info: ZoneInfo, rng: () => number) {
    const add = (o: THREE.Object3D) => this.zoneRoot.add(o);
    // Boundary trees/rocks just outside the playable area to frame the world.
    const kind = info.theme === 'forest' || info.theme === 'town' ? 'tree' : 'rock';
    const step = info.theme === 'arena' ? 5 : 4;
    for (let x = -2; x <= info.w + 2; x += step) {
      for (const z of [-2.5 - rng() * 2, info.h + 2.5 + rng() * 2]) add(buildObstacle({ x: x + rng(), z, r: 1 + rng() * 0.6, kind } as Obstacle, info.theme, rng()));
    }
    for (let z = -2; z <= info.h + 2; z += step) {
      for (const x of [-2.5 - rng() * 2, info.w + 2.5 + rng() * 2]) add(buildObstacle({ x, z: z + rng(), r: 1 + rng() * 0.6, kind } as Obstacle, info.theme, rng()));
    }
    if (info.theme === 'town') {
      // Lamp posts
      for (const [x, z] of [[22, 32], [42, 32], [32, 22], [32, 42]]) {
        const lamp = new THREE.Group();
        lamp.position.set(x, 0, z);
        lamp.add(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.6, 6), mat('#343a40')));
        lamp.children[0].position.y = 1.3;
        const bulb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), mat('#ffe066', { emissive: '#fcc419', ei: 2 }));
        bulb.position.y = 2.7;
        lamp.add(bulb);
        add(lamp);
      }
    }
    if (info.theme === 'lava') {
      const lavaMat = new THREE.MeshBasicMaterial({ color: '#ff6b00' });
      for (let i = 0; i < 14; i++) {
        const pool = new THREE.Mesh(new THREE.CircleGeometry(1 + rng() * 2.5, 12), lavaMat);
        pool.rotation.x = -Math.PI / 2;
        const side = rng() < 0.5 ? 4 + rng() * 6 : info.w - 4 - rng() * 6;
        pool.position.set(side, 0.02, 10 + rng() * (info.h - 20));
        add(pool);
      }
      const glow = new THREE.PointLight('#ff6b00', 12, 40, 1.5);
      glow.position.set(35, 6, 22);
      add(glow);
    }
    if (info.theme === 'ash') {
      const emberMat = new THREE.MeshBasicMaterial({ color: '#ff8c42' });
      for (let i = 0; i < 40; i++) {
        const c = new THREE.Mesh(new THREE.CircleGeometry(0.3 + rng() * 0.8, 6), emberMat);
        c.rotation.x = -Math.PI / 2;
        c.position.set(rng() * info.w, 0.02, rng() * info.h);
        add(c);
      }
    }
  }

  clearEntities() {
    for (const v of this.views.values()) this.disposeView(v);
    this.views.clear();
    for (const f of this.floaters) f.el.remove();
    this.floaters = [];
    for (const b of this.booms) this.scene.remove(b.mesh);
    this.booms = [];
  }

  private disposeView(v: View) {
    this.scene.remove(v.obj);
    v.label?.remove();
  }

  // ------------------------------------------------------------------ snapshots
  applySnap(ents: EntSnap[], fx: FxEvent[] | undefined) {
    const now = this.time;
    for (const s of ents) {
      let v = this.views.get(s.id);
      if (!v) { v = this.createView(s); this.views.set(s.id, v); }
      const prevStatus = v.s.s ?? 0;
      v.s = s;
      v.seen = now;
      if (v.rig && s.a !== undefined && s.a !== v.lastAnim) { v.lastAnim = s.a; v.attackT = 0.3; }
      if ((s.s ?? 0) & ST.DEAD && !(prevStatus & ST.DEAD)) v.deathT = 0.001;
      if (!((s.s ?? 0) & ST.DEAD)) v.deathT = 0;
      this.updateRelations(v);
    }
    for (const [id, v] of this.views) {
      if (v.seen !== now) { this.disposeView(v); this.views.delete(id); }
    }
    if (fx) for (const e of fx) this.handleFx(e);
  }

  private updateRelations(v: View) {
    const s = v.s;
    if (s.k === 'm') { v.hostile = true; v.friendly = false; return; }
    if (s.k !== 'p' && s.k !== 'pet') { v.hostile = false; v.friendly = false; return; }
    const ownerId = s.k === 'pet' ? s.tm : s.id;
    if (ownerId === this.me) { v.hostile = false; v.friendly = true; return; }
    const ownerSnap = ownerId != null ? this.views.get(ownerId)?.s : undefined;
    const name = s.k === 'pet' ? ownerSnap?.n : s.n;
    const party = !!name && this.partyNames.has(name);
    const tag = s.k === 'pet' ? ownerSnap?.g : s.g;
    const arena = this.zone?.def === 'arena';
    if (arena) {
      const team = s.k === 'pet' ? ownerSnap?.tm : s.tm;
      v.friendly = team === this.myTeam; v.hostile = !v.friendly;
    } else if (this.zone?.pvp) {
      v.friendly = party || (!!tag && tag === this.guildTag);
      v.hostile = !v.friendly;
    } else { v.friendly = party; v.hostile = false; }
  }

  private createView(s: EntSnap): View {
    let obj: THREE.Object3D;
    let rig: Rig | undefined;
    let label: HTMLDivElement | undefined;
    let hpFill: HTMLDivElement | undefined;
    switch (s.k) {
      case 'p': rig = buildHero(s.c ?? 'vanguard'); obj = rig.root; break;
      case 'pet': rig = buildMonster('wolf', '#63e6be', 0.6, true); obj = rig.root; break;
      case 'm': {
        const def = MONSTERS[s.c ?? ''];
        rig = buildMonster(def?.shape ?? 'ghoul', def?.color ?? '#888', def?.radius ?? 0.7);
        obj = rig.root;
        if (def?.elite) obj.scale.multiplyScalar(1.05);
        break;
      }
      case 'npc': rig = buildNpc(s.c ?? ''); obj = rig.root; break;
      case 'po': obj = buildPortal(s.c === 'town' ? '#4dabf7' : s.c === 'frontier' ? '#ff6b6b' : '#9775fa'); break;
      case 'l': obj = buildLoot(RARITY_INFO[s.c as keyof typeof RARITY_INFO]?.color ?? '#fff'); break;
      case 'pr': {
        const color = projectileColor(s.c ?? '');
        obj = new THREE.Mesh(new THREE.IcosahedronGeometry(s.c?.startsWith('atk_') ? 0.18 : 0.32, 1), new THREE.MeshBasicMaterial({ color }));
        const trail = new THREE.Mesh(new THREE.ConeGeometry(0.15, 1.1, 6), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45 }));
        trail.rotation.x = -Math.PI / 2;
        trail.position.z = -0.55;
        obj.add(trail);
        obj.position.y = 1.2;
        break;
      }
      case 'tg': {
        obj = new THREE.Group();
        const color = s.c === 'meteor' ? '#ff922b' : '#ff2020';
        const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
        ring.rotation.x = -Math.PI / 2;
        const fill = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false }));
        fill.rotation.x = -Math.PI / 2;
        fill.name = 'fill';
        obj.add(ring, fill);
        obj.scale.setScalar(s.r ?? 1);
        obj.position.y = 0.05;
        break;
      }
      default: obj = new THREE.Group();
    }
    this.scene.add(obj);
    if (s.k === 'p' || s.k === 'm' || s.k === 'npc' || s.k === 'pet' || s.k === 'po' || s.k === 'l') {
      label = document.createElement('div');
      label.className = `label label-${s.k}`;
      if (s.k === 'l') {
        label.textContent = s.n ?? '';
        label.style.color = RARITY_INFO[s.c as keyof typeof RARITY_INFO]?.color ?? '#fff';
        label.dataset.loot = String(s.id);
      } else if (s.k === 'po' || s.k === 'npc') {
        label.textContent = s.n ?? '';
      } else {
        const name = document.createElement('div');
        name.className = 'lname';
        label.appendChild(name);
        const bar = document.createElement('div');
        bar.className = 'hpbar';
        hpFill = document.createElement('div');
        bar.appendChild(hpFill);
        label.appendChild(bar);
      }
      this.overlay.appendChild(label);
    }
    const v: View = { s, obj, rig, x: s.x, z: s.z, f: s.f, label, hpFill, lastAnim: s.a ?? 0, attackT: 0, deathT: (s.s ?? 0) & ST.DEAD ? 1 : 0, walkT: 0, hostile: false, friendly: false, seen: this.time };
    obj.position.x = s.x; obj.position.z = s.z;
    return v;
  }

  // ------------------------------------------------------------------ fx
  private handleFx(e: FxEvent) {
    switch (e.k) {
      case 'dmg': {
        const v = this.views.get(e.id);
        if (!v) return;
        const mine = e.src === this.me || this.views.get(e.src ?? -1)?.s.tm === this.me;
        const onMe = e.id === this.me;
        if (!mine && !onMe && !v.friendly) return;
        this.floater(v, String(e.v), onMe ? 'dmg-me' : e.crit ? 'dmg-crit' : 'dmg');
        if (onMe && e.v > 0) this.camShake = Math.min(0.4, this.camShake + 0.12);
        break;
      }
      case 'heal': { const v = this.views.get(e.id); if (v) this.floater(v, `+${e.v}`, 'heal'); break; }
      case 'lvl': { const v = this.views.get(e.id); if (v) { this.floater(v, 'LEVEL UP!', 'lvl'); this.boom(v.x, v.z, 2.5, '#ffd43b'); } break; }
      case 'boom': this.boom(e.x, e.z, e.r, e.color); break;
      case 'cast': {
        const sk = SKILLS[e.skill];
        const v = this.views.get(e.id);
        if (sk && v && (sk.kind === 'buff' || sk.kind === 'heal' || sk.kind === 'summon' || sk.kind === 'blink')) this.boom(v.x, v.z, sk.radius ?? 1.5, sk.color);
        if (sk?.kind === 'blink' && v) { v.x = e.x; v.z = e.z; }
        break;
      }
      case 'die': break;
    }
  }

  private floater(v: View, text: string, cls: string) {
    const el = document.createElement('div');
    el.className = `floater ${cls}`;
    el.textContent = text;
    this.overlay.appendChild(el);
    const h = v.rig?.height ?? 2;
    this.floaters.push({ el, x: v.x + (Math.random() - 0.5) * 0.8, y: h + 0.3, z: v.z, t: 0, life: cls === 'lvl' ? 2 : 1.1 });
  }

  boom(x: number, z: number, r: number, color: string) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.6, 1, 32), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.1, z);
    this.scene.add(m);
    this.booms.push({ mesh: m, t: 0, life: 0.5, r });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 24), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(x, 0.08, z);
    this.scene.add(disc);
    this.booms.push({ mesh: disc, t: 0, life: 0.35, r });
  }

  showClick(x: number, z: number, color = '#8ce99a') {
    this.clickMarker.position.set(x, 0.06, z);
    (this.clickMarker.material as THREE.MeshBasicMaterial).color.set(color);
    this.clickMarker.visible = true;
    this.clickT = 0.5;
  }

  // ------------------------------------------------------------------ frame
  frame(dt: number) {
    this.time += dt;
    const k = 1 - Math.exp(-dt * 14);
    const kp = 1 - Math.exp(-dt * 22);
    const w = innerWidth, h = innerHeight;
    const v3 = new THREE.Vector3();
    for (const v of this.views.values()) {
      const s = v.s;
      const kk = s.k === 'pr' ? kp : k;
      // Snap if very far (teleport/blink).
      if (Math.hypot(s.x - v.x, s.z - v.z) > 8) { v.x = s.x; v.z = s.z; }
      v.x += (s.x - v.x) * kk;
      v.z += (s.z - v.z) * kk;
      let df = s.f - v.f;
      while (df > Math.PI) df -= Math.PI * 2;
      while (df < -Math.PI) df += Math.PI * 2;
      v.f += df * Math.min(1, dt * 12);
      v.obj.position.x = v.x;
      v.obj.position.z = v.z;
      if (s.k !== 'tg' && s.k !== 'po' && s.k !== 'l') v.obj.rotation.y = v.f;
      if (s.k === 'tg') {
        const fill = v.obj.getObjectByName('fill');
        if (fill) fill.scale.setScalar(Math.max(0.02, s.p ?? 0));
      }
      if (s.k === 'l') {
        const gem = v.obj.getObjectByName('gem');
        if (gem) { gem.rotation.y += dt * 2; gem.position.y = 0.45 + Math.sin(this.time * 3 + v.s.id) * 0.08; }
      }
      if (s.k === 'po') {
        const glow = v.obj.getObjectByName('glow');
        if (glow) glow.rotation.z += dt;
      }
      if (v.rig) this.animate(v, dt);

      // Overhead label
      if (v.label) {
        const top = s.k === 'l' ? 1 : s.k === 'po' ? 3.6 : (v.rig?.height ?? 2) + 0.4;
        v3.set(v.x, top, v.z).project(this.camera);
        const visible = v3.z < 1 && Math.abs(v3.x) < 1.1 && Math.abs(v3.y) < 1.1;
        const showUnit = s.k === 'p' || s.k === 'npc' || s.k === 'po' || s.k === 'l' || v.s.id === this.hoverId || v.s.id === this.targetId || ((s.hp ?? 0) < (s.mhp ?? 0)) || ((s.s ?? 0) & (ST.ELITE | ST.BOSS));
        const dead = ((s.s ?? 0) & ST.DEAD) && s.k !== 'p';
        if (!visible || !showUnit || dead) { v.label.style.display = 'none'; continue; }
        v.label.style.display = '';
        v.label.style.transform = `translate(-50%, -100%) translate(${((v3.x + 1) / 2) * w}px, ${((1 - v3.y) / 2) * h}px)`;
        if (v.hpFill) {
          const nameEl = v.label.firstChild as HTMLDivElement;
          const lvl = s.lv ? ` <span class="lv">${s.lv}</span>` : '';
          const tag = s.g ? `<span class="gtag">&lt;${escapeHtml(s.g)}&gt;</span> ` : '';
          const html = `${tag}${escapeHtml(s.n ?? '')}${lvl}`;
          if (nameEl.innerHTML !== html) nameEl.innerHTML = html;
          const pct = Math.max(0, Math.min(100, ((s.hp ?? 0) / (s.mhp || 1)) * 100));
          v.hpFill.style.width = `${pct}%`;
          const cls = v.s.id === this.me ? 'self' : v.hostile || s.k === 'm' ? 'enemy' : v.friendly ? 'ally' : 'neutral';
          v.label.dataset.rel = cls;
          if ((s.s ?? 0) & ST.BOSS) v.label.dataset.rel = 'boss';
          else if ((s.s ?? 0) & ST.ELITE) v.label.dataset.rel = 'elite';
        }
      }
    }

    // floaters
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.t += dt;
      if (f.t >= f.life) { f.el.remove(); this.floaters.splice(i, 1); continue; }
      v3.set(f.x, f.y + f.t * 1.6, f.z).project(this.camera);
      f.el.style.transform = `translate(-50%, -50%) translate(${((v3.x + 1) / 2) * w}px, ${((1 - v3.y) / 2) * h}px)`;
      f.el.style.opacity = String(1 - Math.max(0, (f.t - f.life * 0.6) / (f.life * 0.4)));
    }
    for (let i = this.booms.length - 1; i >= 0; i--) {
      const b = this.booms[i];
      b.t += dt;
      const p = b.t / b.life;
      if (p >= 1) { this.scene.remove(b.mesh); b.mesh.geometry.dispose(); this.booms.splice(i, 1); continue; }
      b.mesh.scale.setScalar(b.r * (0.4 + 0.6 * Math.sqrt(p)));
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p);
    }
    if (this.clickT > 0) {
      this.clickT -= dt;
      this.clickMarker.scale.setScalar(1 + (0.5 - this.clickT));
      (this.clickMarker.material as THREE.MeshBasicMaterial).opacity = this.clickT * 2;
      if (this.clickT <= 0) this.clickMarker.visible = false;
    }
    // selection ring
    const sel = this.targetId != null ? this.views.get(this.targetId) : this.hoverId != null ? this.views.get(this.hoverId) : undefined;
    if (sel && sel.rig && !((sel.s.s ?? 0) & ST.DEAD)) {
      this.selRing.visible = true;
      this.selRing.position.set(sel.x, 0.05, sel.z);
      const r = (sel.s.k === 'm' ? MONSTERS[sel.s.c ?? '']?.radius ?? 0.7 : 0.6) + 0.3;
      this.selRing.scale.setScalar(r);
      (this.selRing.material as THREE.MeshBasicMaterial).color.set(sel.hostile ? '#ff6b6b' : sel.s.k === 'npc' ? '#ffd43b' : '#69db7c');
    } else this.selRing.visible = false;

    // animated decor
    const spin = this.zoneRoot.getObjectByName('spin');
    if (spin) { spin.rotation.y += dt; spin.position.y = 2.8 + Math.sin(this.time * 2) * 0.15; }

    // camera follow
    const meV = this.views.get(this.me);
    if (meV) {
      const dist = 21 * this.zoom;
      const shake = this.camShake > 0 ? (Math.random() - 0.5) * this.camShake : 0;
      this.camShake = Math.max(0, this.camShake - dt * 1.5);
      this.camera.position.set(meV.x + shake, dist * 1.05, meV.z + dist * 0.78 + shake);
      this.camera.lookAt(meV.x, 0.8, meV.z);
      this.sun.position.set(meV.x - 15, 35, meV.z + 10);
      this.sun.target.position.set(meV.x, 0, meV.z);
    }
    this.renderer.render(this.scene, this.camera);
  }

  private animate(v: View, dt: number) {
    const rig = v.rig!;
    const s = v.s;
    const status = s.s ?? 0;
    const moving = !!s.m;
    if (moving) v.walkT += dt * 9; else v.walkT *= 0.85;
    const swing = moving ? Math.sin(v.walkT) * 0.7 : 0;
    rig.legs.forEach((l, i) => { l.rotation.x = (i % 2 === 0 ? swing : -swing) * (rig.legs.length > 2 ? 0.6 : 1); });
    const bob = rig.float ? 0.35 + Math.sin(this.time * 2.5 + s.id) * 0.15 : moving ? Math.abs(Math.sin(v.walkT)) * 0.06 : 0;
    rig.body.position.y = bob;
    if (v.attackT > 0) {
      v.attackT = Math.max(0, v.attackT - dt);
      const p = 1 - v.attackT / 0.3;
      const lunge = Math.sin(p * Math.PI);
      rig.body.position.z = lunge * 0.25;
      if (rig.arms[1]) rig.arms[1].rotation.x = -lunge * 1.8;
      if (rig.arms[0] && s.k !== 'p') rig.arms[0].rotation.x = -lunge * 1.2;
    } else {
      rig.body.position.z = 0;
      rig.arms.forEach((a, i) => { a.rotation.x = moving ? (i % 2 ? swing : -swing) * 0.6 : 0; });
    }
    // wings flap for floaters
    if (rig.float && rig.arms.length) rig.arms.forEach((a, i) => (a.rotation.y = (i ? -1 : 1) * (0.5 + Math.sin(this.time * 10) * 0.3)));
    if (s.c === 'vorgath') rig.arms.forEach((a, i) => (a.rotation.z = (i ? -1 : 1) * Math.sin(this.time * 2) * 0.25));
    // death
    if (status & ST.DEAD) {
      v.deathT = Math.min(1, v.deathT + dt * 2.5);
      rig.body.rotation.z = v.deathT * (Math.PI / 2);
      rig.body.position.y = -v.deathT * 0.3;
    } else {
      rig.body.rotation.z = (status & ST.STUN) ? Math.sin(this.time * 8) * 0.12 : 0;
    }
    // stealth transparency
    const stealth = !!(status & ST.STEALTH);
    if (stealth !== !!v.obj.userData.stealth) {
      v.obj.userData.stealth = stealth;
      v.obj.traverse(o => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        if (stealth) { m.userData.mat = m.material; m.material = (m.material as THREE.Material).clone(); (m.material as THREE.Material).transparent = true; (m.material as THREE.Material).opacity = 0.3; }
        else if (m.userData.mat) m.material = m.userData.mat;
      });
    }
    // status auras
    let aura = v.obj.getObjectByName('aura') as THREE.Mesh | undefined;
    const auraColor = status & ST.SHIELD ? '#ffe066' : status & ST.EMPOWER ? '#ff8787' : status & ST.SLOW ? '#74c0fc' : status & ST.STUN ? '#ffd43b' : null;
    if (auraColor && !(status & ST.DEAD)) {
      if (!aura) {
        aura = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.85, 24), new THREE.MeshBasicMaterial({ color: auraColor, transparent: true, opacity: 0.8, depthWrite: false }));
        aura.rotation.x = -Math.PI / 2;
        aura.position.y = 0.08;
        aura.name = 'aura';
        v.obj.add(aura);
      }
      (aura.material as THREE.MeshBasicMaterial).color.set(auraColor);
      aura.visible = true;
      aura.rotation.z += dt * 2;
    } else if (aura) aura.visible = false;
    // npc marker bob
    const marker = v.obj.getObjectByName('marker');
    if (marker) marker.position.y = 2.7 + Math.sin(this.time * 3) * 0.1;
  }

  // ------------------------------------------------------------------ picking
  groundPoint(sx: number, sy: number): { x: number; z: number } | null {
    const ndc = new THREE.Vector2((sx / innerWidth) * 2 - 1, -(sy / innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, p)) return null;
    return { x: p.x, z: p.z };
  }

  /** Finds the entity under the cursor using screen-space distance to its body centre. */
  pickEntity(sx: number, sy: number, filter: (v: View) => boolean, radiusPx = 42): View | null {
    let best: View | null = null;
    let bd = radiusPx * radiusPx;
    const v3 = new THREE.Vector3();
    for (const v of this.views.values()) {
      if (!filter(v)) continue;
      const hgt = v.rig ? v.rig.height * 0.5 : 0.5;
      v3.set(v.x, hgt, v.z).project(this.camera);
      if (v3.z > 1) continue;
      const px = ((v3.x + 1) / 2) * innerWidth, py = ((1 - v3.y) / 2) * innerHeight;
      const scale = v.s.k === 'm' ? Math.max(1, (MONSTERS[v.s.c ?? '']?.radius ?? 0.7) / 0.7) : 1;
      const d = ((px - sx) ** 2 + (py - sy) ** 2) / (scale * scale);
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  nearestHostile(maxDist: number): View | null {
    const me = this.views.get(this.me);
    if (!me) return null;
    let best: View | null = null, bd = maxDist * maxDist;
    for (const v of this.views.values()) {
      if (!v.hostile || !v.rig || ((v.s.s ?? 0) & ST.DEAD)) continue;
      const d = (v.x - me.x) ** 2 + (v.z - me.z) ** 2;
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  // ------------------------------------------------------------------ minimap
  drawMinimap(ctx: CanvasRenderingContext2D, size: number) {
    if (!this.zone || !this.groundTex) return;
    const z = this.zone;
    const sc = size / Math.max(z.w, z.h);
    ctx.clearRect(0, 0, size, size);
    ctx.globalAlpha = 0.85;
    ctx.drawImage(this.groundTex, 0, 0, z.w * sc, z.h * sc);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    for (const o of this.obstacles) { ctx.beginPath(); ctx.arc(o.x * sc, o.z * sc, Math.max(1, o.r * sc), 0, 7); ctx.fill(); }
    const dot = (x: number, y: number, r: number, c: string) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x * sc, y * sc, r, 0, 7); ctx.fill(); };
    for (const v of this.views.values()) {
      const s = v.s;
      if ((s.s ?? 0) & ST.DEAD) continue;
      if (s.k === 'po') dot(v.x, v.z, 4, '#b197fc');
      else if (s.k === 'npc') dot(v.x, v.z, 3, '#ffd43b');
      else if (s.k === 'm') dot(v.x, v.z, (s.s ?? 0) & ST.BOSS ? 5 : (s.s ?? 0) & ST.ELITE ? 3 : 2, '#ff6b6b');
      else if (s.k === 'p' && s.id !== this.me) dot(v.x, v.z, 3, v.hostile ? '#ff922b' : v.friendly ? '#69db7c' : '#74c0fc');
      else if (s.k === 'l') dot(v.x, v.z, 2, RARITY_INFO[s.c as keyof typeof RARITY_INFO]?.color ?? '#fff');
    }
    const me = this.views.get(this.me);
    if (me) {
      ctx.save();
      ctx.translate(me.x * sc, me.z * sc);
      ctx.rotate(-me.f + Math.PI);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(4, 4); ctx.lineTo(-4, 4); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
  }
}

function projectileColor(c: string): string {
  if (c.startsWith('atk_')) {
    const id = c.slice(4);
    if (id === 'arcanist') return '#91a7ff';
    if (id === 'beastcaller') return '#d8f5a2';
    return MONSTERS[id]?.color ?? '#ffa94d';
  }
  return SKILLS[c]?.color ?? '#fff';
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

/** Paints a stylised ground texture (also reused for the minimap). */
function paintGround(info: ZoneInfo, palette: string[], obstacles: Obstacle[]): HTMLCanvasElement {
  const px = 8; // pixels per world unit
  const c = document.createElement('canvas');
  c.width = Math.min(2048, info.w * px);
  c.height = Math.min(2048, info.h * px);
  const sx = c.width / info.w, sz = c.height / info.h;
  const g = c.getContext('2d')!;
  const rng = mulberry32(info.seed);
  g.fillStyle = palette[0];
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < (info.w * info.h) / 6; i++) {
    g.fillStyle = palette[Math.floor(rng() * palette.length)];
    g.globalAlpha = 0.25 + rng() * 0.3;
    g.beginPath();
    g.arc(rng() * c.width, rng() * c.height, (0.5 + rng() * 3) * sx, 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;
  const def = ZONES[info.def];
  if (info.theme === 'town') {
    g.fillStyle = '#a89f91';
    g.beginPath(); g.arc(32 * sx, 32 * sz, 13 * sx, 0, 7); g.fill();
    g.strokeStyle = '#8f8678'; g.lineWidth = 3 * sx;
    g.beginPath(); g.arc(32 * sx, 32 * sz, 13 * sx, 0, 7); g.stroke();
    g.fillStyle = '#a89f91';
    g.fillRect(29 * sx, 0, 6 * sx, 32 * sz);
    g.fillRect(32 * sx, 29 * sz, 32 * sx, 6 * sz);
    for (let i = 0; i < 300; i++) {
      g.fillStyle = rng() < 0.5 ? '#988f82' : '#b5ac9e';
      const a = rng() * 7, r = rng() * 12;
      g.fillRect((32 + Math.cos(a) * r) * sx, (32 + Math.sin(a) * r) * sz, sx * 0.9, sz * 0.9);
    }
  }
  if (info.theme === 'arena') {
    g.strokeStyle = '#7a6545'; g.lineWidth = 1.5 * sx;
    g.beginPath(); g.arc(20 * sx, 20 * sz, 17 * sx, 0, 7); g.stroke();
    g.beginPath(); g.arc(20 * sx, 20 * sz, 4 * sx, 0, 7); g.stroke();
  }
  if (info.theme === 'lava') {
    g.fillStyle = '#6a5448';
    g.fillRect(25 * sx, 0, 20 * sx, c.height);
    g.fillStyle = '#74574a';
    g.beginPath(); g.arc(35 * sx, 22 * sz, 18 * sx, 0, 7); g.fill();
  }
  if (def) {
    // camp clearings
    for (const camp of def.camps) {
      g.fillStyle = 'rgba(0,0,0,0.12)';
      g.beginPath(); g.arc(camp.x * sx, camp.z * sz, ((camp.spread ?? 3) + 3) * sx, 0, 7); g.fill();
    }
    // paths from spawn to portals
    g.strokeStyle = 'rgba(160,140,110,0.5)';
    g.lineWidth = 2.5 * sx;
    for (const p of def.portals) { g.beginPath(); g.moveTo(def.spawn.x * sx, def.spawn.z * sz); g.lineTo(p.x * sx, p.z * sz); g.stroke(); }
  }
  // obstacle shadows / bases
  g.fillStyle = 'rgba(0,0,0,0.18)';
  for (const o of obstacles) { g.beginPath(); g.arc(o.x * sx + sx * 0.5, o.z * sz + sz * 0.5, o.r * sx * 1.1, 0, 7); g.fill(); }
  return c;
}

export { CLASSES };
