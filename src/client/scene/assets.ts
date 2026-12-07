import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Bench palette shared by 3D materials and the DOM. */
export const PALETTE = {
  walnut: '#7b3b28',
  walnutDark: '#5a2919',
  mat: '#2f4a7a',
  matLine: '#5d7bb0',
  slate: '#4b4f5a',
  periwinkle: '#8d86dc',
  coral: '#e2533f',
  steel: '#a3a7b3',
  paper: '#f4f1ea',
};

const TOON_COLORS: Record<string, string> = {
  Periwinkle: '#9089e0',
  Graphite: '#2d3038',
  Steel: '#aab0bc',
  Coral: '#e2533f',
  Bristle: '#e6e7ee',
  Slate: '#4d515c',
  Key: '#c9cbd2',
  Glass: '#cfe3f5',
  Tint: '#e8a35a',
  Paper: '#f3efe6',
};

let gradient: THREE.DataTexture | null = null;

/** Three-band ramp for the cel look. */
export const toonGradient = () => {
  if (gradient) return gradient;
  const data = new Uint8Array([90, 90, 90, 255, 175, 175, 175, 255, 255, 255, 255, 255]);
  gradient = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  gradient.minFilter = THREE.NearestFilter;
  gradient.magFilter = THREE.NearestFilter;
  gradient.needsUpdate = true;
  return gradient;
};

export const toon = (color: string, opts: Partial<THREE.MeshToonMaterialParameters> = {}) =>
  new THREE.MeshToonMaterial({ color: new THREE.Color(color), gradientMap: toonGradient(), ...opts });

const outlineMat = new THREE.MeshBasicMaterial({ color: 0x1c1a22, side: THREE.BackSide });

/** Swap glTF materials for toon ones by name and add an inverted-hull outline. */
const stylize = (root: THREE.Object3D, outline = 0.018) => {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  for (const m of meshes) {
    const src = Array.isArray(m.material) ? m.material : [m.material];
    const mats = src.map((mm) => {
      const name = (mm as THREE.Material).name.replace(/\.\d+$/, '');
      const color = TOON_COLORS[name] ?? '#cccccc';
      return name === 'Glass'
        ? new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false })
        : toon(color);
    });
    m.material = Array.isArray(m.material) ? mats : mats[0]!;
    m.geometry.computeVertexNormals();
    if (outline > 0) {
      const hull = new THREE.Mesh(m.geometry, outlineMat);
      hull.scale.setScalar(1 + outline);
      hull.renderOrder = -1;
      m.add(hull);
    }
  }
  return root;
};

export type ModelName =
  | 'air_bulb'
  | 'soft_brush'
  | 'tweezers'
  | 'loupe'
  | 'retouch_pen'
  | 'tint_brush'
  | 'caddy'
  | 'proof_key';

export const MODEL_NAMES: ModelName[] = [
  'air_bulb',
  'soft_brush',
  'tweezers',
  'loupe',
  'retouch_pen',
  'tint_brush',
  'caddy',
  'proof_key',
];

export const loadModels = async (base = ''): Promise<Record<ModelName, THREE.Object3D>> => {
  const loader = new GLTFLoader();
  const entries = await Promise.all(
    MODEL_NAMES.map(async (name) => {
      try {
        const gltf = await loader.loadAsync(`${base}models/${name}.glb`);
        const outline = name === 'caddy' || name === 'proof_key' ? 0.006 : 0.03;
        return [name, stylize(gltf.scene, outline)] as const;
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
  t.anisotropy = 4;
  if (repeat !== 1) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  }
  return t;
};

export const walnutTexture = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const x = c.getContext('2d')!;
  x.fillStyle = PALETTE.walnut;
  x.fillRect(0, 0, 512, 512);
  // planks
  for (let p = 0; p < 4; p++) {
    const y0 = p * 128;
    x.fillStyle = p % 2 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.03)';
    x.fillRect(0, y0, 512, 128);
    x.fillStyle = 'rgba(40,14,6,0.55)';
    x.fillRect(0, y0, 512, 2);
    for (let i = 0; i < 26; i++) {
      x.strokeStyle = `rgba(${40 + Math.random() * 30},${14 + Math.random() * 10},6,${0.12 + Math.random() * 0.18})`;
      x.lineWidth = 1 + Math.random() * 2;
      x.beginPath();
      const yy = y0 + 6 + Math.random() * 116;
      x.moveTo(0, yy);
      for (let xx = 0; xx <= 512; xx += 32) x.lineTo(xx, yy + Math.sin(xx / 70 + i) * 3 + (Math.random() - 0.5) * 2);
      x.stroke();
    }
  }
  return canvasTex(c, 3);
};

export const matTexture = (wUnits: number, hUnits: number) => {
  const ppu = 160;
  const W = Math.round(wUnits * ppu);
  const H = Math.round(hUnits * ppu);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const x = c.getContext('2d')!;
  x.fillStyle = PALETTE.mat;
  x.fillRect(0, 0, W, H);
  // denim speckle
  for (let i = 0; i < W * H * 0.02; i++) {
    x.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,20,0.08)';
    x.fillRect(Math.random() * W, Math.random() * H, 2, 2);
  }
  const step = ppu * 0.125;
  for (let gx = step; gx < W; gx += step) {
    const major = Math.round(gx / step) % 4 === 0;
    x.strokeStyle = major ? 'rgba(120,150,205,0.55)' : 'rgba(120,150,205,0.25)';
    x.lineWidth = major ? 2 : 1;
    x.beginPath();
    x.moveTo(gx, 0);
    x.lineTo(gx, H);
    x.stroke();
  }
  for (let gy = step; gy < H; gy += step) {
    const major = Math.round(gy / step) % 4 === 0;
    x.strokeStyle = major ? 'rgba(120,150,205,0.55)' : 'rgba(120,150,205,0.25)';
    x.lineWidth = major ? 2 : 1;
    x.beginPath();
    x.moveTo(0, gy);
    x.lineTo(W, gy);
    x.stroke();
  }
  // worn edge
  x.strokeStyle = 'rgba(200,190,170,0.35)';
  x.lineWidth = 6;
  x.strokeRect(10, 10, W - 20, H - 20);
  for (let i = 0; i < 120; i++) {
    x.fillStyle = 'rgba(215,200,175,0.25)';
    const edge = Math.random() < 0.5;
    x.fillRect(edge ? Math.random() * W : Math.random() < 0.5 ? 4 : W - 10, edge ? (Math.random() < 0.5 ? 4 : H - 10) : Math.random() * H, 3 + Math.random() * 8, 2);
  }
  return canvasTex(c);
};

/** Soft window light with leaf shadows, laid over the desk with additive blending. */
export const windowLightTexture = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 512, 512);
  g.addColorStop(0, 'rgba(255,214,160,0.55)');
  g.addColorStop(1, 'rgba(255,214,160,0)');
  x.fillStyle = g;
  x.beginPath();
  x.moveTo(40, 0);
  x.lineTo(300, 0);
  x.lineTo(512, 300);
  x.lineTo(512, 470);
  x.closePath();
  x.fill();
  // window mullions
  x.globalCompositeOperation = 'destination-out';
  x.strokeStyle = 'rgba(0,0,0,1)';
  x.lineWidth = 14;
  x.beginPath();
  x.moveTo(170, 0);
  x.lineTo(512, 385);
  x.stroke();
  // leaves
  for (let i = 0; i < 40; i++) {
    x.save();
    x.translate(60 + Math.random() * 200, Math.random() * 160);
    x.rotate(Math.random() * Math.PI);
    x.beginPath();
    x.ellipse(0, 0, 18 + Math.random() * 14, 7 + Math.random() * 4, 0, 0, Math.PI * 2);
    x.fillStyle = 'rgba(0,0,0,0.8)';
    x.fill();
    x.restore();
  }
  const t = canvasTex(c);
  return t;
};

/** Radial blob for soft contact shadows. */
export const blobTexture = () => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(64, 64, 10, 64, 64, 64);
  g.addColorStop(0, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return canvasTex(c);
};
