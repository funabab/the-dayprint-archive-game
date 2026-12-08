import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Bench palette shared by 3D materials and the DOM. */
export const PALETTE = {
  wood: '#b06a3c',
  woodDark: '#7a4226',
  mat: '#2f79b8',
  matDeep: '#1f5c94',
  matLine: '#9fd0ee',
  coral: '#e8543d',
  paper: '#f6f1e4',
  ink: '#2b2233',
};

const ramps = new Map<string, THREE.DataTexture>();

const ramp = (key: string, steps: number[]) => {
  const cached = ramps.get(key);
  if (cached) return cached;
  const data = new Uint8Array(steps.flatMap((v) => [v, v, v, 255]));
  const tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  ramps.set(key, tex);
  return tex;
};

/**
 * Three hard bands for objects: shadow, body colour, lit. The lit band only
 * starts at faces turned well toward the sun, so from above each object shows
 * a bright side, a body tone and a shadow side instead of one flat colour.
 */
export const toonGradient = () => ramp('model', [84, 84, 84, 172, 172, 172, 255, 255]);

/** Flat ground (desk, mat): fully lit unless it faces away, so only cast shadows mark it. */
export const groundGradient = () => ramp('ground', [150, 255, 255, 255]);

export const toon = (color: THREE.ColorRepresentation, opts: Partial<THREE.MeshToonMaterialParameters> = {}) =>
  new THREE.MeshToonMaterial({ color: new THREE.Color(color), gradientMap: toonGradient(), ...opts });

/** Ink line colour shared by the 3D outlines and the DOM. */
export const INK_LINE = '#43201a';

let inkMaterial: THREE.ShaderMaterial | null = null;

/**
 * Inverted-hull outline: the back faces of a slightly inflated copy, drawn in
 * flat ink. The width is set in view space so every object gets the same line.
 */
const ink = () => {
  if (inkMaterial) return inkMaterial;
  inkMaterial = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { width: { value: 0.011 }, color: { value: new THREE.Color(INK_LINE) } },
    vertexShader: `
      uniform float width;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        mv.xyz += normalize(normalMatrix * normal) * width;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 color;
      void main() {
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  return inkMaterial;
};

/** A welded, smooth-normal copy of a mesh, so the hull stays closed across hard edges. */
const hullOf = (mesh: THREE.Mesh) => {
  const bare = new THREE.BufferGeometry();
  bare.setAttribute('position', mesh.geometry.getAttribute('position').clone());
  if (mesh.geometry.index) bare.setIndex(mesh.geometry.index.clone());
  const welded = mergeVertices(bare, 1e-4);
  welded.computeVertexNormals();
  const hull = new THREE.Mesh(welded, ink());
  hull.name = 'ink';
  return hull;
};

/** Swap glTF materials for toon ones (keeping their base colour), crease the shading and add ink lines. */
const stylize = (root: THREE.Object3D) => {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) meshes.push(o);
  });
  for (const o of meshes) {
    let glass = false;
    const convert = (mm: THREE.Material) => {
      // the Blender script writes display (sRGB) values into the base colour slot
      const raw = mm instanceof THREE.MeshStandardMaterial ? mm.color : new THREE.Color('#cccccc');
      const base = new THREE.Color().setRGB(raw.r, raw.g, raw.b, THREE.SRGBColorSpace);
      if (mm.name.startsWith('Glass')) {
        glass = true;
        return new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.28, depthWrite: false });
      }
      return toon(base);
    };
    const hull = hullOf(o);
    o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    o.geometry = toCreasedNormals(o.geometry, Math.PI / 3.2);
    o.castShadow = true;
    o.receiveShadow = false;
    if (!glass) o.add(hull);
  }
  return root;
};

export type ModelName = 'air_bulb' | 'soft_brush' | 'tweezers' | 'loupe' | 'retouch_pen' | 'tint_brush' | 'glove' | 'step_wedge' | 'colour_dial' | 'props';

export const MODEL_NAMES: ModelName[] = ['air_bulb', 'soft_brush', 'tweezers', 'loupe', 'retouch_pen', 'tint_brush', 'glove', 'step_wedge', 'colour_dial', 'props'];

export const loadModels = async (base = ''): Promise<Record<ModelName, THREE.Object3D>> => {
  const loader = new GLTFLoader();
  const entries = await Promise.all(
    MODEL_NAMES.map(async (name) => {
      try {
        const gltf = await loader.loadAsync(`${base}models/${name}.glb`);
        return [name, stylize(gltf.scene)] as const;
      } catch (err) {
        console.warn(`model ${name} failed`, err);
        return [name, new THREE.Group()] as const;
      }
    }),
  );
  return Object.fromEntries(entries) as Record<ModelName, THREE.Object3D>;
};

/* ---------------------------------------------------------------- textures */

const canvasTex = (c: HTMLCanvasElement, repeat = 1) => {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat !== 1) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  }
  return t;
};

/** Warm painted desk boards: broad colour patches and a few long grain strokes. */
export const woodTexture = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const x = c.getContext('2d')!;
  x.fillStyle = PALETTE.wood;
  x.fillRect(0, 0, 1024, 1024);
  const boards = 4;
  const bh = 1024 / boards;
  for (let b = 0; b < boards; b++) {
    const y0 = b * bh;
    const tintA = ['rgba(255,190,120,0.10)', 'rgba(90,40,10,0.10)', 'rgba(255,170,90,0.06)', 'rgba(70,30,10,0.14)'][b]!;
    x.fillStyle = tintA;
    x.fillRect(0, y0, 1024, bh);
    // painterly blotches
    for (let i = 0; i < 26; i++) {
      const w = 120 + Math.random() * 380;
      const hh = 10 + Math.random() * 34;
      x.fillStyle = Math.random() < 0.5 ? 'rgba(255,205,140,0.07)' : 'rgba(80,34,12,0.08)';
      x.beginPath();
      x.ellipse(Math.random() * 1024, y0 + Math.random() * bh, w, hh, 0, 0, Math.PI * 2);
      x.fill();
    }
    // grain
    for (let i = 0; i < 14; i++) {
      x.strokeStyle = `rgba(92,42,18,${0.1 + Math.random() * 0.16})`;
      x.lineWidth = 1.5 + Math.random() * 3;
      x.beginPath();
      const yy = y0 + 14 + Math.random() * (bh - 28);
      x.moveTo(-10, yy);
      const ph = Math.random() * 6;
      for (let xx = 0; xx <= 1040; xx += 40) x.lineTo(xx, yy + Math.sin(xx / 150 + ph) * 5);
      x.stroke();
    }
    // seam between boards
    x.fillStyle = 'rgba(58,24,10,0.55)';
    x.fillRect(0, y0, 1024, 4);
    x.fillStyle = 'rgba(255,214,160,0.18)';
    x.fillRect(0, y0 + 4, 1024, 3);
  }
  return canvasTex(c, 2.5);
};

/** Blue cutting mat with a fine grid, heavier inch lines and a ruler border. */
export const matTexture = (wUnits: number, hUnits: number) => {
  const ppu = 200;
  const W = Math.round(wUnits * ppu);
  const H = Math.round(hUnits * ppu);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#2b7fd2');
  g.addColorStop(1, '#1f66b4');
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  // brushed variation
  for (let i = 0; i < 70; i++) {
    x.fillStyle = Math.random() < 0.5 ? 'rgba(120,190,255,0.04)' : 'rgba(10,30,90,0.06)';
    x.beginPath();
    x.ellipse(Math.random() * W, Math.random() * H, 80 + Math.random() * 260, 30 + Math.random() * 90, Math.random() * 3, 0, Math.PI * 2);
    x.fill();
  }
  const inset = ppu * 0.14;
  const step = ppu * 0.1;
  x.save();
  x.beginPath();
  x.rect(inset, inset, W - inset * 2, H - inset * 2);
  x.clip();
  const cx = W / 2;
  const cy = H / 2;
  const line = (x0: number, y0: number, x1: number, y1: number, major: boolean) => {
    x.strokeStyle = major ? 'rgba(190,228,250,0.38)' : 'rgba(170,215,245,0.13)';
    x.lineWidth = major ? 2 : 1;
    x.beginPath();
    x.moveTo(x0, y0);
    x.lineTo(x1, y1);
    x.stroke();
  };
  for (let i = -200; i <= 200; i++) {
    const major = i % 5 === 0;
    line(cx + i * step, 0, cx + i * step, H, major);
    line(0, cy + i * step, W, cy + i * step, major);
  }
  // long diagonals, as printed on cutting mats
  x.strokeStyle = 'rgba(190,228,250,0.22)';
  x.lineWidth = 1.5;
  for (const [dx, dy] of [[1, 1], [1, -1], [1, 0.577], [1, -0.577]] as const) {
    x.beginPath();
    x.moveTo(cx - dx * W, cy - dy * W);
    x.lineTo(cx + dx * W, cy + dy * W);
    x.stroke();
  }
  x.restore();
  // border and ruler ticks
  x.strokeStyle = 'rgba(215,238,252,0.85)';
  x.lineWidth = 3;
  x.strokeRect(inset, inset, W - inset * 2, H - inset * 2);
  x.fillStyle = 'rgba(215,238,252,0.8)';
  x.font = `${Math.round(ppu * 0.05)}px sans-serif`;
  x.textAlign = 'center';
  for (let i = -200; i <= 200; i++) {
    const px = cx + i * step;
    const py = cy + i * step;
    const len = i % 5 === 0 ? inset * 0.45 : inset * 0.22;
    if (px > inset && px < W - inset) {
      x.fillRect(px - 1, inset - len, 2, len);
      x.fillRect(px - 1, H - inset, 2, len);
      if (i % 10 === 0) x.fillText(String(Math.abs(i / 10)), px, inset * 0.42);
    }
    if (py > inset && py < H - inset) {
      x.fillRect(inset - len, py - 1, len, 2);
      x.fillRect(W - inset, py - 1, len, 2);
    }
  }
  return canvasTex(c);
};

/**
 * Window light for the desk: warm sun patches (drawn additively) or the cool
 * shade between them (drawn as a dark overlay), sharing one window shape.
 */
export const windowTexture = (kind: 'sun' | 'shade') => {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d')!;
  const sun = kind === 'sun';
  if (!sun) {
    x.fillStyle = 'rgba(24,26,84,1)';
    x.fillRect(0, 0, S, S);
    x.globalCompositeOperation = 'destination-out';
  }
  // four panes of a window, sheared as the low sun throws them
  x.filter = 'blur(7px)';
  x.fillStyle = sun ? 'rgba(255,222,170,1)' : 'rgba(0,0,0,1)';
  x.save();
  x.transform(1, 0.12, -0.55, 1, 150, -10);
  const panes: [number, number, number, number][] = [
    [40, 60, 150, 190],
    [206, 60, 150, 190],
    [40, 266, 150, 190],
    [206, 266, 150, 190],
  ];
  for (const [px, py, pw, ph] of panes) x.fillRect(px, py, pw, ph);
  x.restore();
  // a few leaves from a plant on the sill break the top edge
  x.globalCompositeOperation = sun ? 'destination-out' : 'source-over';
  x.fillStyle = sun ? 'rgba(0,0,0,0.9)' : 'rgba(24,26,84,0.9)';
  x.filter = 'blur(4px)';
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 22; i++) {
    x.save();
    x.translate(150 + rnd() * 250, 40 + rnd() * 120);
    x.rotate(rnd() * Math.PI);
    x.beginPath();
    x.ellipse(0, 0, 20 + rnd() * 18, 7 + rnd() * 5, 0, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }
  x.filter = 'none';
  return canvasTex(c);
};

/** Radial blob for soft contact shadows and puffs of air. */
export const blobTexture = (inner = 0.15) => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(64, 64, 64 * inner, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return canvasTex(c);
};

/** Four-point sparkle. */
/** A shaft of light: bright where it enters at the top, fading out along its length, soft at the sides. */
export const rayTexture = () => {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const x = c.getContext('2d')!;
  const across = x.createLinearGradient(0, 0, 64, 0);
  across.addColorStop(0, 'rgba(255,255,255,0)');
  across.addColorStop(0.35, 'rgba(255,255,255,1)');
  across.addColorStop(0.65, 'rgba(255,255,255,1)');
  across.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = across;
  x.fillRect(0, 0, 64, 256);
  x.globalCompositeOperation = 'destination-in';
  const along = x.createLinearGradient(0, 0, 0, 256);
  along.addColorStop(0, 'rgba(0,0,0,1)');
  along.addColorStop(0.55, 'rgba(0,0,0,0.55)');
  along.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = along;
  x.fillRect(0, 0, 64, 256);
  return canvasTex(c);
};

export const sparkTexture = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  x.translate(32, 32);
  x.fillStyle = '#fff';
  x.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? 5 : 30;
    const a = (i * Math.PI) / 4;
    x.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  x.closePath();
  x.fill();
  return canvasTex(c);
};
