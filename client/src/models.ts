// Procedural low-poly models: every character, monster and prop is built from primitives.
import * as THREE from 'three';
import type { Obstacle } from '@mb/shared';

export interface Rig {
  root: THREE.Group;
  body: THREE.Object3D; // bobbing part
  legs: THREE.Object3D[];
  arms: THREE.Object3D[];
  weapon?: THREE.Object3D;
  float?: boolean;
  height: number;
}

const matCache = new Map<string, THREE.Material>();
export function mat(color: string, opts: { emissive?: string; ei?: number; rough?: number; metal?: number; opacity?: number } = {}): THREE.MeshStandardMaterial {
  const key = JSON.stringify([color, opts]);
  let m = matCache.get(key) as THREE.MeshStandardMaterial | undefined;
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color, flatShading: true, roughness: opts.rough ?? 0.8, metalness: opts.metal ?? 0.05,
      emissive: opts.emissive ?? '#000000', emissiveIntensity: opts.ei ?? 1,
      transparent: opts.opacity !== undefined, opacity: opts.opacity ?? 1,
    });
    matCache.set(key, m);
  }
  return m;
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const me = new THREE.Mesh(geo, m);
  me.position.set(x, y, z);
  me.castShadow = true;
  return me;
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const sph = (r: number, d = 1) => new THREE.IcosahedronGeometry(r, d);
const cyl = (rt: number, rb: number, h: number, s = 7) => new THREE.CylinderGeometry(rt, rb, h, s);
const cone = (r: number, h: number, s = 6) => new THREE.ConeGeometry(r, h, s);

/** A pivot whose child hangs downward so rotation swings like a limb. */
function limb(geo: THREE.BufferGeometry, m: THREE.Material, len: number, x: number, y: number, z: number): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.add(mesh(geo, m, 0, -len / 2, 0));
  return g;
}

// ------------------------------------------------------------------ heroes
const SKIN = '#e0b48a';

export function buildHero(cls: string): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const palette: Record<string, { main: string; trim: string; dark: string }> = {
    arcanist: { main: '#3b5bdb', trim: '#ffd43b', dark: '#1c2a6b' },
    beastcaller: { main: '#2f9e44', trim: '#a9e34b', dark: '#5c3d1e' },
    vanguard: { main: '#adb5bd', trim: '#f59f00', dark: '#495057' },
    shadowstalker: { main: '#3d2a5a', trim: '#c77dff', dark: '#18121f' },
  };
  const c = palette[cls] ?? palette.vanguard;
  const main = mat(c.main, { metal: cls === 'vanguard' ? 0.6 : 0.05, rough: cls === 'vanguard' ? 0.4 : 0.8 });
  const trim = mat(c.trim, { metal: 0.4, rough: 0.5 });
  const dark = mat(c.dark);
  const skin = mat(SKIN);

  const legL = limb(box(0.22, 0.7, 0.24), dark, 0.7, -0.15, 0.75, 0);
  const legR = limb(box(0.22, 0.7, 0.24), dark, 0.7, 0.15, 0.75, 0);
  body.add(legL, legR);
  const bulk = cls === 'vanguard' ? 1.25 : cls === 'shadowstalker' ? 0.9 : 1;
  if (cls === 'arcanist') body.add(mesh(cone(0.45, 1.0, 8), main, 0, 0.75, 0)); // robe skirt
  body.add(mesh(box(0.6 * bulk, 0.65, 0.36 * bulk), main, 0, 1.15, 0)); // torso
  body.add(mesh(box(0.62 * bulk, 0.1, 0.38 * bulk), trim, 0, 0.86, 0)); // belt
  const head = mesh(sph(0.22, 1), skin, 0, 1.68, 0);
  body.add(head);
  const armL = limb(box(0.16, 0.6, 0.18), main, 0.6, -0.4 * bulk, 1.42, 0);
  const armR = limb(box(0.16, 0.6, 0.18), main, 0.6, 0.4 * bulk, 1.42, 0);
  body.add(armL, armR);
  let weapon: THREE.Object3D | undefined;

  switch (cls) {
    case 'arcanist': {
      const hat = mesh(cone(0.3, 0.6, 7), main, 0, 2.0, 0);
      hat.rotation.z = 0.12;
      body.add(hat, mesh(cyl(0.38, 0.38, 0.05, 10), main, 0, 1.78, 0));
      const staff = new THREE.Group();
      staff.add(mesh(cyl(0.04, 0.05, 1.6), mat('#6b4423'), 0, 0, 0));
      staff.add(mesh(sph(0.13, 1), mat('#74c0fc', { emissive: '#4dabf7', ei: 2 }), 0, 0.85, 0));
      staff.position.set(0, -0.55, 0.15);
      armR.add(staff);
      weapon = staff;
      break;
    }
    case 'beastcaller': {
      body.add(mesh(cone(0.3, 0.45, 6), main, 0, 1.86, -0.04)); // hood
      body.add(mesh(box(0.55, 0.9, 0.06), mat('#2b8a3e'), 0, 1.05, -0.22)); // cloak
      const bow = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.03, 4, 12, Math.PI), mat('#8d5524'));
      bow.rotation.set(0, Math.PI / 2, Math.PI / 2);
      bow.position.set(0, -0.5, 0.12);
      armL.add(bow);
      body.add(mesh(cyl(0.08, 0.08, 0.6), mat('#5c3d1e'), 0.15, 1.2, -0.28)); // quiver
      weapon = bow;
      break;
    }
    case 'vanguard': {
      body.add(mesh(box(0.3, 0.22, 0.3), mat('#868e96', { metal: 0.7, rough: 0.35 }), 0, 1.75, 0)); // helm
      body.add(mesh(box(0.34, 0.06, 0.34), trim, 0, 1.87, 0));
      body.add(mesh(sph(0.17, 0), trim, -0.48, 1.5, 0), mesh(sph(0.17, 0), trim, 0.48, 1.5, 0)); // pauldrons
      const shield = mesh(box(0.08, 0.7, 0.55), mat('#c92a2a', { metal: 0.3 }), 0, -0.45, 0.1);
      shield.add(mesh(box(0.1, 0.25, 0.25), trim, 0.01, 0, 0));
      shield.position.x = -0.12;
      armL.add(shield);
      const axe = new THREE.Group();
      axe.add(mesh(cyl(0.04, 0.04, 1.1), mat('#5c3d1e')));
      axe.add(mesh(box(0.05, 0.35, 0.4), mat('#ced4da', { metal: 0.8, rough: 0.3 }), 0, 0.42, 0.18));
      axe.position.set(0, -0.6, 0.2);
      axe.rotation.x = Math.PI / 2.4;
      armR.add(axe);
      weapon = axe;
      break;
    }
    case 'shadowstalker': {
      body.add(mesh(box(0.34, 0.12, 0.3), mat('#c77dff', { emissive: '#7b2cbf', ei: 0.6 }), 0, 1.62, 0.05)); // mask
      body.add(mesh(cone(0.27, 0.4, 6), dark, 0, 1.86, 0)); // hood
      const scarf = mesh(box(0.12, 0.5, 0.04), trim, 0.1, 1.3, -0.22);
      scarf.rotation.z = 0.3;
      body.add(scarf);
      const dagger = () => {
        const d = new THREE.Group();
        d.add(mesh(cone(0.05, 0.5, 4), mat('#e9ecef', { metal: 0.9, rough: 0.2 }), 0, 0.25, 0));
        d.add(mesh(box(0.14, 0.04, 0.04), trim));
        d.position.set(0, -0.6, 0.1);
        d.rotation.x = Math.PI / 2;
        return d;
      };
      armL.add(dagger());
      weapon = dagger();
      armR.add(weapon);
      break;
    }
  }
  return { root, body, legs: [legL, legR], arms: [armL, armR], weapon, height: 2.1 };
}

// ------------------------------------------------------------------ monsters
export function buildMonster(shape: string, color: string, radius: number, glow = false): Rig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const m = mat(color, glow ? { emissive: color, ei: 0.8, opacity: 0.75 } : {});
  const dark = mat(new THREE.Color(color).multiplyScalar(0.55).getStyle());
  const eye = mat('#ffec99', { emissive: '#ffd43b', ei: 2 });
  const legs: THREE.Object3D[] = [];
  const arms: THREE.Object3D[] = [];
  let height = 1.5;
  let float = false;

  switch (shape) {
    case 'wolf': {
      body.add(mesh(box(0.5, 0.45, 1.1), m, 0, 0.75, 0));
      const head = mesh(box(0.38, 0.36, 0.45), m, 0, 0.95, 0.68);
      head.add(mesh(box(0.22, 0.18, 0.3), dark, 0, -0.06, 0.3));
      head.add(mesh(cone(0.08, 0.2, 4), dark, -0.12, 0.26, -0.05), mesh(cone(0.08, 0.2, 4), dark, 0.12, 0.26, -0.05));
      head.add(mesh(sph(0.04, 0), eye, -0.1, 0.05, 0.23), mesh(sph(0.04, 0), eye, 0.1, 0.05, 0.23));
      body.add(head);
      const tail = mesh(box(0.1, 0.1, 0.5), m, 0, 0.9, -0.75);
      tail.rotation.x = -0.5;
      body.add(tail);
      for (const [x, z] of [[-0.18, 0.38], [0.18, 0.38], [-0.18, -0.38], [0.18, -0.38]]) legs.push(limb(box(0.13, 0.55, 0.13), dark, 0.55, x, 0.55, z));
      height = 1.3;
      break;
    }
    case 'boar': {
      body.add(mesh(sph(0.6, 1), m, 0, 0.8, 0).translateZ(0).rotateX(0));
      body.children[0].scale.set(1, 0.85, 1.35);
      const head = mesh(box(0.5, 0.45, 0.45), dark, 0, 0.8, 0.8);
      head.add(mesh(cone(0.06, 0.35, 4), mat('#f8f9fa'), -0.2, -0.05, 0.25).rotateX(-1.2));
      head.add(mesh(cone(0.06, 0.35, 4), mat('#f8f9fa'), 0.2, -0.05, 0.25).rotateX(-1.2));
      head.add(mesh(sph(0.04, 0), eye, -0.13, 0.1, 0.23), mesh(sph(0.04, 0), eye, 0.13, 0.1, 0.23));
      body.add(head);
      for (let i = 0; i < 5; i++) body.add(mesh(cone(0.08, 0.35, 4), dark, 0, 1.3, 0.4 - i * 0.2).rotateX(-0.3));
      for (const [x, z] of [[-0.3, 0.4], [0.3, 0.4], [-0.3, -0.4], [0.3, -0.4]]) legs.push(limb(box(0.16, 0.45, 0.16), dark, 0.45, x, 0.45, z));
      height = 1.5;
      break;
    }
    case 'spider': {
      body.add(mesh(sph(0.45, 1), m, 0, 0.6, -0.35));
      body.add(mesh(sph(0.28, 1), dark, 0, 0.55, 0.25));
      for (let i = 0; i < 4; i++) body.add(mesh(sph(0.05, 0), mat('#ff6b6b', { emissive: '#fa5252', ei: 2 }), -0.12 + i * 0.08, 0.66, 0.5));
      for (let i = 0; i < 8; i++) {
        const side = i < 4 ? -1 : 1;
        const k = i % 4;
        const leg = new THREE.Group();
        leg.position.set(side * 0.25, 0.6, 0.3 - k * 0.22);
        const seg = mesh(box(0.7, 0.06, 0.06), dark, side * 0.35, 0.1, 0);
        seg.rotation.z = side * -0.5;
        leg.add(seg);
        const seg2 = mesh(box(0.06, 0.6, 0.06), dark, side * 0.68, -0.2, 0);
        leg.add(seg2);
        legs.push(leg);
      }
      height = 1.1;
      break;
    }
    case 'ghoul': {
      const torso = mesh(box(0.55, 0.7, 0.4), m, 0, 1.15, 0.1);
      torso.rotation.x = 0.35;
      body.add(torso);
      body.add(mesh(sph(0.24, 1), dark, 0, 1.55, 0.35));
      body.add(mesh(sph(0.04, 0), eye, -0.09, 1.58, 0.57), mesh(sph(0.04, 0), eye, 0.09, 1.58, 0.57));
      legs.push(limb(box(0.18, 0.75, 0.2), dark, 0.75, -0.16, 0.78, 0), limb(box(0.18, 0.75, 0.2), dark, 0.75, 0.16, 0.78, 0));
      arms.push(limb(box(0.14, 0.95, 0.14), m, 0.95, -0.4, 1.4, 0.25), limb(box(0.14, 0.95, 0.14), m, 0.95, 0.4, 1.4, 0.25));
      height = 1.9;
      break;
    }
    case 'imp': {
      body.add(mesh(sph(0.35, 1), m, 0, 1.1, 0));
      body.add(mesh(sph(0.25, 1), m, 0, 1.6, 0.05));
      body.add(mesh(cone(0.06, 0.3, 4), dark, -0.14, 1.85, 0).rotateZ(0.4), mesh(cone(0.06, 0.3, 4), dark, 0.14, 1.85, 0).rotateZ(-0.4));
      body.add(mesh(sph(0.05, 0), eye, -0.08, 1.63, 0.22), mesh(sph(0.05, 0), eye, 0.08, 1.63, 0.22));
      const wingM = mat(new THREE.Color(color).multiplyScalar(0.7).getStyle(), { opacity: 0.85 });
      const wl = mesh(new THREE.PlaneGeometry(0.7, 0.5), wingM, -0.45, 1.3, -0.2); wl.rotation.y = 0.6;
      const wr = mesh(new THREE.PlaneGeometry(0.7, 0.5), wingM, 0.45, 1.3, -0.2); wr.rotation.y = -0.6;
      (wingM as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      body.add(wl, wr);
      arms.push(wl, wr);
      body.add(mesh(sph(0.12, 1), mat('#ffd43b', { emissive: '#ff922b', ei: 2 }), 0.35, 1.1, 0.2));
      float = true;
      height = 2;
      break;
    }
    case 'wraith': {
      const robe = mat(color, { opacity: 0.8 });
      body.add(mesh(cone(0.5, 1.6, 8), robe, 0, 1.0, 0));
      body.add(mesh(sph(0.28, 1), robe, 0, 1.9, 0));
      body.add(mesh(sph(0.06, 0), mat('#a5d8ff', { emissive: '#74c0fc', ei: 3 }), -0.1, 1.92, 0.22), mesh(sph(0.06, 0), mat('#a5d8ff', { emissive: '#74c0fc', ei: 3 }), 0.1, 1.92, 0.22));
      arms.push(limb(box(0.12, 0.8, 0.12), robe, 0.8, -0.45, 1.6, 0.1), limb(box(0.12, 0.8, 0.12), robe, 0.8, 0.45, 1.6, 0.1));
      float = true;
      height = 2.3;
      break;
    }
    case 'golem': {
      const rune = mat('#66d9e8', { emissive: '#22b8cf', ei: 2 });
      body.add(mesh(box(1.2, 1.1, 0.8), m, 0, 1.7, 0));
      body.add(mesh(box(0.6, 0.5, 0.55), dark, 0, 2.5, 0.1));
      body.add(mesh(box(0.4, 0.1, 0.05), rune, 0, 2.55, 0.39));
      body.add(mesh(box(0.25, 0.25, 0.05), rune, 0, 1.8, 0.41));
      legs.push(limb(box(0.4, 1.0, 0.4), dark, 1.0, -0.35, 1.15, 0), limb(box(0.4, 1.0, 0.4), dark, 1.0, 0.35, 1.15, 0));
      arms.push(limb(box(0.4, 1.2, 0.4), m, 1.2, -0.85, 2.1, 0), limb(box(0.4, 1.2, 0.4), m, 1.2, 0.85, 2.1, 0));
      height = 3;
      break;
    }
    case 'wyrm': {
      const scale = mat(color, { rough: 0.5, metal: 0.2 });
      const belly = mat('#f08c00');
      const ember = mat('#ffa94d', { emissive: '#ff6b00', ei: 2.5 });
      const torso = mesh(sph(1, 1), scale, 0, 2.2, 0);
      torso.scale.set(1.2, 1, 1.8);
      body.add(torso);
      body.add(mesh(sph(0.7, 1), belly, 0, 1.8, 0.5).translateY(0));
      const neck = mesh(cyl(0.35, 0.55, 1.6), scale, 0, 3.0, 1.6);
      neck.rotation.x = 0.7;
      body.add(neck);
      const head = new THREE.Group();
      head.position.set(0, 3.7, 2.3);
      head.add(mesh(box(0.8, 0.6, 1.2), scale));
      head.add(mesh(box(0.6, 0.25, 0.7), dark, 0, -0.3, 0.3));
      head.add(mesh(cone(0.1, 0.8, 5), mat('#212529'), -0.3, 0.5, -0.4).rotateX(-0.8), mesh(cone(0.1, 0.8, 5), mat('#212529'), 0.3, 0.5, -0.4).rotateX(-0.8));
      head.add(mesh(sph(0.09, 0), ember, -0.25, 0.15, 0.6), mesh(sph(0.09, 0), ember, 0.25, 0.15, 0.6));
      body.add(head);
      const wingM = mat(new THREE.Color(color).multiplyScalar(0.6).getStyle());
      wingM.side = THREE.DoubleSide;
      for (const side of [-1, 1]) {
        const wing = new THREE.Group();
        wing.position.set(side * 0.9, 2.9, 0);
        const sail = mesh(new THREE.PlaneGeometry(3.2, 1.8), wingM, side * 1.6, 0.4, 0);
        sail.rotation.x = -Math.PI / 2.4;
        wing.add(sail);
        wing.add(mesh(cyl(0.08, 0.08, 3.2), dark, side * 1.6, 0.9, -0.3).rotateZ(Math.PI / 2));
        body.add(wing);
        arms.push(wing);
      }
      for (let i = 0; i < 5; i++) body.add(mesh(sph(0.5 - i * 0.08, 0), scale, 0, 1.9 - i * 0.15, -1.8 - i * 0.6));
      for (let i = 0; i < 6; i++) body.add(mesh(cone(0.15, 0.5, 4), ember, 0, 3.1 - i * 0.05, 1.0 - i * 0.5).rotateX(-0.3));
      for (const [x, z] of [[-0.8, 0.9], [0.8, 0.9], [-0.8, -0.9], [0.8, -0.9]]) legs.push(limb(box(0.45, 1.3, 0.45), dark, 1.3, x, 1.35, z));
      height = 4.5;
      break;
    }
    default: {
      body.add(mesh(sph(0.5, 1), m, 0, 0.8, 0));
      height = 1.4;
    }
  }
  for (const l of legs) body.add(l);
  for (const a of arms) if (!a.parent) body.add(a);
  const s = radius / (shape === 'wyrm' ? 2.2 : shape === 'golem' ? 1.0 : shape === 'boar' ? 0.75 : 0.65);
  root.scale.setScalar(s);
  return { root, body, legs, arms, float, height: height * s };
}

// ------------------------------------------------------------------ props
export function buildNpc(role: string): Rig {
  const colors: Record<string, string> = { vendor: 'beastcaller', arena: 'vanguard', guild: 'arcanist', raid: 'shadowstalker' };
  const rig = buildHero(colors[role] ?? 'vanguard');
  const marker = mesh(cone(0.18, 0.4, 4), mat('#ffd43b', { emissive: '#fab005', ei: 1.5 }), 0, 2.7, 0);
  marker.rotation.x = Math.PI;
  marker.name = 'marker';
  rig.root.add(marker);
  return rig;
}

export function buildPortal(color = '#9775fa'): THREE.Group {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.4, 0.18, 8, 24), mat('#495057', { metal: 0.5 }));
  ring.position.y = 1.6;
  g.add(ring);
  const glow = new THREE.Mesh(new THREE.CircleGeometry(1.25, 24), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
  glow.position.y = 1.6;
  glow.name = 'glow';
  g.add(glow);
  const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 2, 0.2, 20), mat('#343a40'));
  pad.position.y = 0.1;
  pad.receiveShadow = true;
  g.add(pad);
  const light = new THREE.PointLight(color, 6, 8, 2);
  light.position.y = 1.6;
  g.add(light);
  return g;
}

export function buildObstacle(o: Obstacle, theme: string, seed: number): THREE.Object3D {
  const g = new THREE.Group();
  g.position.set(o.x, 0, o.z);
  g.rotation.y = seed * 6.28;
  const r = o.r;
  switch (o.kind) {
    case 'tree': {
      const ashy = theme === 'ash';
      g.add(mesh(cyl(0.18 * r, 0.28 * r, 1.6 * r), mat(ashy ? '#3b3330' : '#6b4423'), 0, 0.8 * r, 0));
      const leaf = mat(ashy ? '#55524d' : seed > 0.5 ? '#2b8a3e' : '#37b24d');
      g.add(mesh(cone(1.1 * r, 1.8 * r, 7), leaf, 0, 2.2 * r, 0));
      g.add(mesh(cone(0.85 * r, 1.4 * r, 7), leaf, 0, 3.0 * r, 0));
      break;
    }
    case 'rock': {
      const rk = mesh(new THREE.DodecahedronGeometry(r, 0), mat(theme === 'ash' ? '#57534e' : '#868e96'), 0, r * 0.45, 0);
      rk.scale.set(1, 0.7, 0.9);
      g.add(rk);
      break;
    }
    case 'crystal': {
      const cm = mat('#e599f7', { emissive: '#be4bdb', ei: 1.2, opacity: 0.85 });
      for (let i = 0; i < 4; i++) {
        const c = mesh(cone(0.3 * r, 2.2 * r * (0.6 + ((i * 37) % 10) / 20), 5), cm, Math.cos(i * 1.7) * 0.4 * r, r, Math.sin(i * 1.7) * 0.4 * r);
        c.rotation.z = (i - 1.5) * 0.2;
        g.add(c);
      }
      break;
    }
    case 'ruin': {
      const st = mat('#6c6a66');
      g.add(mesh(box(r * 0.6, r * 2.4, r * 0.6), st, -r * 0.5, r * 1.2, 0));
      g.add(mesh(box(r * 0.6, r * 1.4, r * 0.6), st, r * 0.5, r * 0.7, 0));
      g.add(mesh(box(r * 1.8, r * 0.3, r * 0.7), st, 0, r * 0.15, r * 0.4));
      break;
    }
    case 'pillar': {
      const st = mat(theme === 'lava' ? '#3d2b26' : '#adb5bd');
      g.add(mesh(cyl(r * 0.8, r, 5, 8), st, 0, 2.5, 0));
      g.add(mesh(box(r * 2.2, 0.4, r * 2.2), st, 0, 5.1, 0));
      if (theme === 'lava') {
        const brazier = mesh(sph(0.4, 1), mat('#ff922b', { emissive: '#ff6b00', ei: 3 }), 0, 5.6, 0);
        g.add(brazier);
      }
      break;
    }
    case 'fountain': {
      g.rotation.y = 0;
      g.add(mesh(cyl(r * 0.9, r, 0.6, 16), mat('#adb5bd'), 0, 0.3, 0));
      g.add(mesh(cyl(r * 0.82, r * 0.82, 0.1, 16), mat('#4dabf7', { emissive: '#1c7ed6', ei: 0.4, opacity: 0.85 }), 0, 0.62, 0));
      g.add(mesh(cyl(0.3, 0.5, 2.4, 8), mat('#ced4da'), 0, 1.3, 0));
      const orb = mesh(sph(0.45, 1), mat('#a5d8ff', { emissive: '#74c0fc', ei: 1.5 }), 0, 2.8, 0);
      orb.name = 'spin';
      g.add(orb);
      break;
    }
    case 'house': {
      g.add(mesh(box(r * 1.6, r * 1.1, r * 1.4), mat('#e9dcc5'), 0, r * 0.55, 0));
      const roof = mesh(cone(r * 1.35, r * 0.9, 4), mat('#a5432b'), 0, r * 1.55, 0);
      roof.rotation.y = Math.PI / 4;
      g.add(roof);
      g.add(mesh(box(r * 0.35, r * 0.6, 0.05), mat('#5c3d1e'), 0, r * 0.3, r * 0.71));
      break;
    }
  }
  g.traverse(o2 => { if ((o2 as THREE.Mesh).isMesh) { o2.castShadow = true; o2.receiveShadow = true; } });
  return g;
}

export function buildLoot(color: string): THREE.Group {
  const g = new THREE.Group();
  const gem = mesh(new THREE.OctahedronGeometry(0.25, 0), mat(color, { emissive: color, ei: 0.9 }), 0, 0.45, 0);
  gem.name = 'gem';
  g.add(gem);
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.12, 2.5, 6, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }));
  beam.position.y = 1.25;
  g.add(beam);
  return g;
}
