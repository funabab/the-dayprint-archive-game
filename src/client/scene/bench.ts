import * as THREE from 'three';
import type { Vec2 } from '../../shared/types';
import type { Speck } from '../engine/damage';
import { ctx2d, makeCanvas } from '../engine/raster';
import type { Workbench } from '../engine/workbench';
import { applyPose } from '../engine/workbench';
import { blobTexture, groundGradient, matTexture, type ModelName, PALETTE, rayTexture, sparkTexture, toon, windowTexture, woodTexture } from './assets';

export type Hit = {
  /** Image pixels in the fragment's own coordinates (what the brush paints). */
  local: Vec2;
  /** Image pixels in print space (pose applied), for puffs, pins, rotation. */
  world: Vec2;
  frag: 0 | 1;
};

/** A tool lying on the roll below the mat, picked up by clicking it. */
export type RackTool = { key: string; model: ModelName; label: string };
/** Desk rectangle: x0..x1 across, z0..z1 toward the player. */
type Box = { x0: number; x1: number; z0: number; z1: number };
type RackItem = RackTool & { obj: THREE.Group; baseY: number; lift: number; slot: Box; tag: Box; cloth: number };
type Cloth = { box: Box; canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; mesh: THREE.Mesh };

const RACK_PPU = 256;
/** Gap between the print and a tool roll, and the width of a side roll. */
const RACK_GAP = 0.16;
const SIDE_W = 0.68;
/** Models authored lying flat; the rest stand along +Y and are laid down. */
/**
 * Flattens a point onto the mat along the afternoon light: x and z slide with height.
 * The small constant offset keeps a contact shadow under a print lying flat.
 */
const SHADOW_Y = 0.001;
const SHADOW_PROJ = new THREE.Matrix4().set(
  1, 0.5, 0, 0.012 - 0.5 * SHADOW_Y,
  0, 0, 0, SHADOW_Y,
  0, 0.36, 1, 0.012 - 0.36 * SHADOW_Y,
  0, 0, 0, 1,
);
const FLAT_MODELS: ModelName[] = ['glove', 'step_wedge', 'colour_dial'];

export type HeldTool = 'bulb' | 'brush' | 'tweezers' | 'pen' | 'tint' | 'loupe' | 'glove' | null;

/** Tools held flat over the print instead of pointing a tip at it. */
const HELD_FLAT: HeldTool[] = ['loupe', 'glove'];
const DOWN = new THREE.Vector3(0, -1, 0);

const TOOL_MODEL: Record<Exclude<HeldTool, null>, ModelName> = {
  bulb: 'air_bulb',
  brush: 'soft_brush',
  tweezers: 'tweezers',
  pen: 'retouch_pen',
  tint: 'tint_brush',
  loupe: 'loupe',
  glove: 'glove',
};

/** Length from model origin to the working tip along +Y, in model units. */
const TIP: Record<Exclude<HeldTool, null>, number> = {
  bulb: 1.47,
  brush: 1.05,
  tweezers: 0.67,
  pen: 1.02,
  tint: 1.04,
  loupe: 0,
  glove: 0,
};

const PRINT_SIZE = 2;
const THICK = 0.012;
/** Direction a held tool points: down onto the print, leaning like a right hand holds it. */
const TIP_DIR = new THREE.Vector3(-0.6, -0.42, -0.68).normalize();
/** Camera lean from straight-down, in radians. */
const CAM_TILT = (16 * Math.PI) / 180;
const TOOL_SCALE: Record<Exclude<HeldTool, null>, number> = { bulb: 0.46, brush: 0.6, tweezers: 0.85, pen: 0.62, tint: 0.62, loupe: 0.8, glove: 0.4 };

type Frag = {
  /** Tilts the piece about its own middle while the print is still in two. */
  pivot: THREE.Group;
  centre: THREE.Vector3;
  group: THREE.Group;
  front: THREE.Mesh;
  back: THREE.Mesh;
  dust: THREE.InstancedMesh;
  dustShadow: THREE.InstancedMesh;
  shadow: THREE.Group;
  specks: Speck[];
  lift: number;
  liftTarget: number;
};

type Flyer = { pos: THREE.Vector3; vel: THREE.Vector3; life: number; size: number; rot: number };
type Spark = { sprite: THREE.Sprite; vel: THREE.Vector3; life: number; size: number };
type Ring = { mesh: THREE.Mesh; life: number; size: number };

export class Bench {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 1, 0.05, 60);
  readonly canvas: HTMLCanvasElement;
  readonly paper: HTMLCanvasElement;
  readonly back: HTMLCanvasElement;
  readonly m: number;
  readonly PW: number;
  readonly PH: number;
  readonly k: number;
  readonly printW: number;
  readonly printH: number;

  private wb: Workbench;
  private paperTex: THREE.CanvasTexture;
  private printGroup = new THREE.Group();
  private shadowGroup = new THREE.Group();
  private frags: Frag[] = [];
  private raycaster = new THREE.Raycaster();
  private dropRay = new THREE.Raycaster();
  private models: Record<ModelName, THREE.Object3D>;
  private rig = new THREE.Group();
  private rigModel: THREE.Object3D | null = null;
  private held: HeldTool = null;
  private rigTarget = new THREE.Vector3();
  private rigPress = 0;
  private rigPressTarget = 0;
  private squeeze = 0;
  private rigVel = new THREE.Vector3();
  private toolShadow: THREE.Mesh;
  private sparks: Spark[] = [];
  private rings: Ring[] = [];
  private sparkMat: THREE.SpriteMaterial;
  private ringTex: THREE.Texture;
  private bump = 0;
  private cursor: THREE.Mesh;
  private pinMarker: THREE.Group;
  private sourceMarker: THREE.Group;
  private overlay: THREE.Mesh | null = null;
  private overlayCanvas: HTMLCanvasElement | null = null;
  private flyers: Flyer[] = [];
  private flyMesh: THREE.InstancedMesh;
  private layout = { x: 0, y: 0, w: 1, h: 1, W: 1, H: 1 };
  private rack: RackItem[] = [];
  private rackGroup = new THREE.Group();
  private cloths: Cloth[] = [];
  private rackTools: RackTool[] = [];
  private rackSide = false;
  private rackActive = '';
  private rackDone = new Set<string>();
  private rackHover: string | null = null;
  /** Rack footprint on the desk. */
  private rackBox: Box = { x0: 0, x1: 0, z0: 0, z1: 0 };
  private zoom = 1;
  private pan = new THREE.Vector2();
  private tilt = new THREE.Vector2();
  private tiltTarget = new THREE.Vector2();
  /** A torn print that has not been rejoined: each piece tilts on its own. */
  private split = false;
  /** Paper tag on the print's corner that opens the note. It lies on the print, under the tool in hand. */
  private noteTag: THREE.Mesh | null = null;
  private noteCanvas = makeCanvas(288, 128);
  private noteUnread = true;
  private noteT = 0;
  private dirtyPaper = false;
  private needsRender = true;
  private animating = 0;
  private rays: { mesh: THREE.Mesh; base: number; phase: number }[] = [];
  private motes: THREE.Points | null = null;
  private moteHome = new Float32Array(0);
  private moteSeed: number[] = [];
  private ambientAt = 0;
  private stillAir = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private lastT = performance.now();
  private disposed = false;
  onFrame: (() => void) | null = null;

  constructor(host: HTMLElement, wb: Workbench, models: Record<ModelName, THREE.Object3D>) {
    this.wb = wb;
    this.models = models;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'bench-canvas';
    host.appendChild(this.canvas);
    this.scene.background = new THREE.Color('#5a2f1c');

    // ---- paper geometry
    const longest = Math.max(wb.w, wb.h);
    this.m = Math.round(longest * 0.045);
    this.PW = wb.w + this.m * 2;
    this.PH = wb.h + this.m * 2;
    this.k = PRINT_SIZE / Math.max(this.PW, this.PH);
    this.printW = this.PW * this.k;
    this.printH = this.PH * this.k;

    this.paper = makeCanvas(this.PW, this.PH);
    this.back = makeCanvas(Math.round(this.PW / 2), Math.round(this.PH / 2));
    this.drawPaper();
    this.paperTex = new THREE.CanvasTexture(this.paper);
    this.paperTex.colorSpace = THREE.SRGBColorSpace;
    this.paperTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.paperTex.generateMipmaps = true;
    this.paperTex.minFilter = THREE.LinearMipmapLinearFilter;

    this.buildRoom();
    this.buildPrint();
    this.scene.add(this.shadowGroup);
    this.scene.add(this.printGroup);
    this.printGroup.position.y = 0.004;

    this.cursor = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1, 40),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false }),
    );
    this.cursor.rotation.x = -Math.PI / 2;
    this.cursor.visible = false;
    this.cursor.renderOrder = 10;
    this.printGroup.add(this.cursor);

    this.pinMarker = this.marker(PALETTE.coral, true);
    this.sourceMarker = this.marker('#ffffff', false);
    this.printGroup.add(this.pinMarker, this.sourceMarker);

    const flyGeo = new THREE.CircleGeometry(1, 6);
    flyGeo.rotateX(-Math.PI / 2);
    this.flyMesh = new THREE.InstancedMesh(flyGeo, new THREE.MeshBasicMaterial({ color: '#efeadf', transparent: true }), 96);
    this.flyMesh.count = 0;
    this.flyMesh.frustumCulled = false;
    this.scene.add(this.flyMesh);

    this.scene.add(this.rig);
    this.scene.add(this.rackGroup);

    const blob = blobTexture(0.05);
    this.toolShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: blob, color: 0x1a1030, transparent: true, opacity: 0.3, depthWrite: false, depthTest: false }),
    );
    this.toolShadow.rotation.x = -Math.PI / 2;
    this.toolShadow.renderOrder = 8;
    this.toolShadow.visible = false;
    this.scene.add(this.toolShadow);
    this.sparkMat = new THREE.SpriteMaterial({ map: sparkTexture(), color: '#fff3c4', transparent: true, depthTest: false, depthWrite: false });
    this.ringTex = blobTexture(0.72);

    wb.on((e) => {
      if (e.type === 'pixels') this.updatePaper(e.rect);
      if (e.type === 'dust') this.updateDust();
      if (e.type === 'pose') this.updatePose();
    });
    this.updatePaper(null);
    this.updateDust();
    this.updatePose();

    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  /* ================================================================ room */

  private buildRoom() {
    // Late-afternoon sun through a window on the left, cool sky fill from above.
    const hemi = new THREE.HemisphereLight('#fff6ea', '#b06a40', 1.05);
    const sun = new THREE.DirectionalLight('#ffe2b8', 2.0);
    sun.position.set(-6, 6.5, -4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -8;
    sc.right = 8;
    sc.top = 7;
    sc.bottom = -7;
    sc.near = 1;
    sc.far = 24;
    sun.shadow.bias = -0.0015;
    sun.shadow.radius = 1.6;
    this.scene.add(hemi, sun);

    const desk = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), toon('#ffffff', { map: woodTexture(), gradientMap: groundGradient() }));
    desk.rotation.x = -Math.PI / 2;
    desk.position.y = -0.03;
    desk.receiveShadow = true;
    this.scene.add(desk);

    // wide enough to carry a tool roll either side of the print
    const mw = this.printW + (RACK_GAP + SIDE_W) * 2 + 0.3;
    const mh = this.printH + 0.7;
    const shape = new THREE.Shape();
    const r = 0.1;
    shape.moveTo(-mw / 2 + r, -mh / 2);
    shape.lineTo(mw / 2 - r, -mh / 2);
    shape.quadraticCurveTo(mw / 2, -mh / 2, mw / 2, -mh / 2 + r);
    shape.lineTo(mw / 2, mh / 2 - r);
    shape.quadraticCurveTo(mw / 2, mh / 2, mw / 2 - r, mh / 2);
    shape.lineTo(-mw / 2 + r, mh / 2);
    shape.quadraticCurveTo(-mw / 2, mh / 2, -mw / 2, mh / 2 - r);
    shape.lineTo(-mw / 2, -mh / 2 + r);
    shape.quadraticCurveTo(-mw / 2, -mh / 2, -mw / 2 + r, -mh / 2);
    const matGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false, curveSegments: 6 });
    this.planarUV(matGeo, mw, mh);
    const mat = new THREE.Mesh(matGeo, [toon('#ffffff', { map: matTexture(mw, mh), gradientMap: groundGradient() }), toon(PALETTE.matDeep)]);
    mat.rotation.x = -Math.PI / 2;
    mat.position.y = -0.03;
    mat.receiveShadow = true;
    mat.castShadow = true;
    this.scene.add(mat);

    // Window light lies on the desk and mat, under the print, so the photo's own colours stay true.
    const pane = (kind: 'sun' | 'shade', opacity: number, blending: THREE.Blending, y: number) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(13, 13),
        new THREE.MeshBasicMaterial({ map: windowTexture(kind), transparent: true, blending, depthWrite: false, opacity }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(-0.6, y, -0.4);
      m.renderOrder = -3;
      this.scene.add(m);
    };
    pane('shade', 0.3, THREE.NormalBlending, 0.0012);
    pane('sun', 0.3, THREE.AdditiveBlending, 0.0016);

    const props = this.models.props;
    const put = (name: string, x: number, y: number, z: number, ry = 0, scale = 1) => {
      const src = props.getObjectByName(name);
      if (!src) return;
      const o = src.clone();
      o.position.set(x, y + o.position.y * scale, z);
      o.rotation.y += ry;
      o.scale.multiplyScalar(scale);
      this.scene.add(o);
    };
    const top = -mh / 2;
    const right = mw / 2;
    // clutter straddles the mat edge, so it stays in frame beside the print
    put('ArchiveBox', -right - 0.95, -0.03, -0.25, 0.14, 0.95);
    put('Mug', -right - 0.3, -0.03, mh / 2 - 0.15, -0.5, 0.72);
    put('FilmLying', -right - 0.75, -0.03, mh / 2 + 0.55, 0.9, 0.8);
    // each keeps clear of its neighbours: nothing on the desk may pass through anything else
    put('Film', right + 0.18, -0.03, top + 0.3, 0, 0.72);
    put('Ink', right + 0.34, -0.03, -0.3, 0.4, 0.75);
    put('Tape', right + 0.3, -0.03, 0.3, 0.3, 0.62);
    put('Weight', right + 0.22, -0.03, 0.82, 0, 0.62);
    put('Notebook', right + 1.75, -0.03, 1.0, -0.22);
    this.buildRays(-right, top);
  }

  /** Shafts of window light across the top-left of the desk, with dust drifting in them. */
  private buildRays(left: number, top: number) {
    const dir = new THREE.Vector2(0.83, 0.56).normalize();
    const tex = rayTexture();
    const specs = [
      { off: -1.5, w: 0.5, len: 7.2, o: 0.17 },
      { off: -0.75, w: 0.95, len: 8.0, o: 0.22 },
      { off: 0.0, w: 0.42, len: 7.5, o: 0.15 },
      { off: 0.7, w: 1.15, len: 8.4, o: 0.2 },
      { off: 1.55, w: 0.6, len: 7.6, o: 0.14 },
    ];
    specs.forEach((sp, i) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(sp.w, sp.len),
        new THREE.MeshBasicMaterial({ map: tex, color: '#ffe3a8', transparent: true, opacity: sp.o, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }),
      );
      // the far end of each shaft dies out around the top-left corner of the mat
      const ex = left - 0.1 - dir.y * sp.off + dir.x * (i % 2 ? 1.5 : 0.8);
      const ez = top + 0.5 + dir.x * sp.off + dir.y * (i % 2 ? 1.5 : 0.8);
      m.rotation.set(-Math.PI / 2, 0, Math.atan2(dir.x, dir.y));
      m.position.set(ex - (dir.x * sp.len) / 2, 0.9, ez - (dir.y * sp.len) / 2);
      m.renderOrder = 6;
      this.scene.add(m);
      this.rays.push({ mesh: m, base: sp.o, phase: i * 1.7 });
    });
    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 7),
      new THREE.MeshBasicMaterial({ map: blobTexture(0.05), color: '#ffd9a0', transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(left - 2.6, 0.9, top - 1.3);
    glow.renderOrder = 6;
    this.scene.add(glow);

    const N = 46;
    const pos = new Float32Array(N * 3);
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const along = -rnd() * 4.6 + 0.5;
      const across = (rnd() - 0.5) * 3.6;
      pos[i * 3] = left - 0.1 + dir.x * along - dir.y * across;
      pos[i * 3 + 1] = 0.25 + rnd() * 0.8;
      pos[i * 3 + 2] = top + 0.5 + dir.y * along + dir.x * across;
      this.moteSeed.push(rnd() * 6.28);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.motes = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ map: blobTexture(0.2), color: '#fff0cc', size: 0.045, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }),
    );
    this.motes.frustumCulled = false;
    this.motes.renderOrder = 7;
    this.moteHome = pos.slice();
    this.scene.add(this.motes);
  }

  private planarUV(geo: THREE.BufferGeometry, w: number, h: number, mirror = false) {
    const pos = geo.getAttribute('position');
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const u = pos.getX(i) / w + 0.5;
      uv[i * 2] = mirror ? 1 - u : u;
      uv[i * 2 + 1] = pos.getY(i) / h + 0.5;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }

  private marker(color: string, filled: boolean) {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.03, 0.042, 32),
      new THREE.MeshBasicMaterial({ color, depthTest: false }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 12;
    g.add(ring);
    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(filled ? 0.012 : 0.006, 16),
      new THREE.MeshBasicMaterial({ color: filled ? '#1c1a22' : color, depthTest: false }),
    );
    dot.rotation.x = -Math.PI / 2;
    dot.renderOrder = 13;
    g.add(dot);
    if (!filled) {
      for (const a of [0, Math.PI / 2]) {
        const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.004), new THREE.MeshBasicMaterial({ color, depthTest: false }));
        bar.rotation.x = -Math.PI / 2;
        bar.rotation.z = a;
        bar.renderOrder = 12;
        g.add(bar);
      }
    }
    g.visible = false;
    return g;
  }

  /* ================================================================ print */

  /** Image px → print-group plane (x, z). */
  imgToPlane(ix: number, iy: number): THREE.Vector2 {
    return new THREE.Vector2((ix + this.m - this.PW / 2) * this.k, (iy + this.m - this.PH / 2) * this.k);
  }

  planeToImg(x: number, z: number): Vec2 {
    return [x / this.k + this.PW / 2 - this.m, z / this.k + this.PH / 2 - this.m];
  }

  /** Polygon in image px → Shape in the XY plane that maps to the print plane after rotation. */
  private shapeFrom(poly: Vec2[]): THREE.Shape {
    const s = new THREE.Shape();
    poly.forEach(([ix, iy], i) => {
      const p = this.imgToPlane(ix, iy);
      if (i) s.lineTo(p.x, -p.y);
      else s.moveTo(p.x, -p.y);
    });
    s.closePath();
    return s;
  }

  private buildPrint() {
    const { wb, m } = this;
    const L = -m - 4;
    const T = -m - 4;
    const R = wb.w + m + 4;
    const B = wb.h + m + 4;
    const polys: Vec2[][] = [];
    if (wb.prep.tearPath) {
      const path = wb.prep.tearPath.map((p) => [...p] as Vec2);
      path[0] = [path[0]![0], T];
      path[path.length - 1] = [path[path.length - 1]![0], B];
      polys.push([[L, T], ...path, [L, B]]);
      polys.push([path[0]!, [R, T], [R, B], ...[...path].reverse()]);
    } else {
      polys.push([
        [L + 4, T + 4],
        [R - 4, T + 4],
        [R - 4, B - 4],
        [L + 4, B - 4],
      ]);
    }

    const frontMat = new THREE.MeshBasicMaterial({ map: this.paperTex });
    const edgeMat = toon('#f2eee6');
    const backTex = new THREE.CanvasTexture(this.back);
    backTex.colorSpace = THREE.SRGBColorSpace;
    const backMat = new THREE.MeshBasicMaterial({ map: backTex, side: THREE.BackSide });
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x0b0a14, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    const speckGeo = new THREE.CircleGeometry(1, 6);
    speckGeo.rotateX(-Math.PI / 2);
    const speckMat = new THREE.MeshBasicMaterial({ color: '#ece7db' });
    const speckShadowMat = new THREE.MeshBasicMaterial({ color: 0x15121c, transparent: true, opacity: 0.4, depthWrite: false });

    polys.forEach((poly, i) => {
      const shape = this.shapeFrom(poly);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: THICK, bevelEnabled: false, curveSegments: 1 });
      this.planarUV(geo, this.printW, this.printH);
      const front = new THREE.Mesh(geo, [frontMat, edgeMat]);
      front.rotation.x = -Math.PI / 2;
      const backGeo = new THREE.ShapeGeometry(shape, 1);
      this.planarUV(backGeo, this.printW, this.printH, true);
      const back = new THREE.Mesh(backGeo, backMat);
      back.rotation.x = -Math.PI / 2;
      back.position.y = -0.0006;
      const group = new THREE.Group();
      group.add(front, back);

      const specks = wb.dust.filter((s) => s.frag === i);
      const dust = new THREE.InstancedMesh(speckGeo, speckMat, Math.max(1, specks.length));
      const dustShadow = new THREE.InstancedMesh(speckGeo, speckShadowMat, Math.max(1, specks.length));
      dust.count = dustShadow.count = specks.length;
      dust.frustumCulled = dustShadow.frustumCulled = false;
      group.add(dustShadow, dust);

      const shadow = new THREE.Group();
      shadow.matrixAutoUpdate = false;
      const sgeo = new THREE.ShapeGeometry(shape, 1);
      for (let l = 0; l < 3; l++) {
        const sm = new THREE.Mesh(sgeo, shadowMat);
        sm.rotation.x = -Math.PI / 2;
        sm.scale.setScalar(1 + l * 0.012);
        sm.renderOrder = -2;
        sm.frustumCulled = false;
        shadow.add(sm);
      }
      this.shadowGroup.add(shadow);
      const pivot = new THREE.Group();
      pivot.add(group);
      this.printGroup.add(pivot);
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      const centre = new THREE.Vector3((bb.min.x + bb.max.x) / 2, 0, -(bb.min.y + bb.max.y) / 2);
      this.frags.push({ pivot, centre, group, front, back, dust, dustShadow, shadow, specks, lift: 0, liftTarget: 0 });
    });
    this.buildNote();
  }

  private drawNote() {
    const c = this.noteCanvas;
    const x = ctx2d(c);
    x.clearRect(0, 0, c.width, c.height);
    const box = (y: number, fill: string) => {
      x.beginPath();
      x.roundRect(10, y, 252, 84, 16);
      x.fillStyle = fill;
      x.fill();
    };
    box(30, '#3b2418');
    box(18, '#3b2418');
    x.beginPath();
    x.roundRect(16, 24, 240, 72, 11);
    x.fillStyle = '#ffe08a';
    x.fill();
    // page icon
    x.strokeStyle = '#3b2418';
    x.lineWidth = 4.5;
    x.lineJoin = 'round';
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(40, 40);
    x.lineTo(58, 40);
    x.lineTo(68, 50);
    x.lineTo(68, 80);
    x.lineTo(40, 80);
    x.closePath();
    x.moveTo(48, 60);
    x.lineTo(60, 60);
    x.moveTo(48, 70);
    x.lineTo(57, 70);
    x.stroke();
    x.fillStyle = '#3b2418';
    x.font = '44px "Lilita One", sans-serif';
    x.textBaseline = 'middle';
    x.fillText('NOTE', 84, 62);
    if (this.noteUnread) {
      x.beginPath();
      x.arc(258, 24, 15, 0, Math.PI * 2);
      x.fillStyle = '#3b2418';
      x.fill();
      x.beginPath();
      x.arc(258, 24, 10, 0, Math.PI * 2);
      x.fillStyle = '#e2533f';
      x.fill();
    }
  }

  private buildNote() {
    this.drawNote();
    const tex = new THREE.CanvasTexture(this.noteCanvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const w = Math.max(this.printW, this.printH) * 0.17;
    const geo = new THREE.PlaneGeometry(w, (w * this.noteCanvas.height) / this.noteCanvas.width);
    geo.rotateX(-Math.PI / 2);
    const tag = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    const p = this.imgToPlane(0, 0);
    tag.position.set(p.x, THICK + 0.004, p.y);
    tag.rotation.y = 0.09;
    tag.renderOrder = 3;
    tag.visible = false;
    this.frags[0]?.group.add(tag);
    this.noteTag = tag;
  }

  /** Shows or hides the note tag; an unread one carries a red dot and wiggles. */
  setNote(visible: boolean, unread: boolean) {
    const tag = this.noteTag;
    if (!tag) return;
    if (tag.visible === visible && this.noteUnread === unread) return;
    tag.visible = visible;
    if (this.noteUnread !== unread) {
      this.noteUnread = unread;
      this.drawNote();
      const map = (tag.material as THREE.MeshBasicMaterial).map;
      if (map) map.needsUpdate = true;
      tag.rotation.y = 0.09;
      tag.scale.setScalar(1);
    }
    this.needsRender = true;
  }

  /**
   * True when the pointer is on the note tag or close beside it. The glove is drawn larger than
   * the pointer, so whenever the glove looks like it is on the tag, a tap has to count.
   */
  noteAt(clientX: number, clientY: number) {
    const r = this.noteRect();
    if (!r) return false;
    const c = this.canvas.getBoundingClientRect();
    const x = clientX - c.left;
    const y = clientY - c.top;
    const pad = Math.max(22, r.h * 0.7);
    return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
  }

  /** Screen rectangle of the note tag, for the tour. */
  noteRect() {
    const tag = this.noteTag;
    if (!tag?.visible) return undefined;
    tag.geometry.computeBoundingBox();
    const bb = tag.geometry.boundingBox!;
    tag.updateWorldMatrix(true, false);
    const pts = [[bb.min.x, bb.min.z], [bb.max.x, bb.min.z], [bb.min.x, bb.max.z], [bb.max.x, bb.max.z]].map(([px, pz]) => this.toScreen(tag.localToWorld(new THREE.Vector3(px, 0, pz))));
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }

  private drawPaper() {
    const x = ctx2d(this.paper);
    x.fillStyle = PALETTE.paper;
    x.fillRect(0, 0, this.PW, this.PH);
    for (let i = 0; i < (this.PW * this.PH) / 140; i++) {
      x.fillStyle = Math.random() < 0.5 ? 'rgba(120,110,90,0.05)' : 'rgba(255,255,255,0.4)';
      x.fillRect(Math.random() * this.PW, Math.random() * this.PH, 1.5, 1.5);
    }
    const g = x.createRadialGradient(this.PW / 2, this.PH / 2, this.PW * 0.3, this.PW / 2, this.PH / 2, this.PW * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(120,95,50,0.12)');
    x.fillStyle = g;
    x.fillRect(0, 0, this.PW, this.PH);
    this.drawBack();
  }

  private drawBack() {
    const c = this.back;
    const x = ctx2d(c);
    const W = c.width;
    const H = c.height;
    x.fillStyle = '#efe9dc';
    x.fillRect(0, 0, W, H);
    for (let i = 0; i < (W * H) / 90; i++) {
      x.fillStyle = 'rgba(120,100,70,0.06)';
      x.fillRect(Math.random() * W, Math.random() * H, 1.5, 1.5);
    }
  }

  private updatePaper(rect: { x: number; y: number; w: number; h: number } | null) {
    const x = ctx2d(this.paper);
    const d = this.wb.display;
    if (rect) x.putImageData(d, this.m, this.m, rect.x, rect.y, rect.w, rect.h);
    else x.putImageData(d, this.m, this.m);
    this.dirtyPaper = true;
    this.needsRender = true;
  }

  private updateDust() {
    const mtx = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    for (const f of this.frags) {
      f.specks.forEach((s, i) => {
        const p = this.imgToPlane(s.x, s.y);
        const r = (s.size / 2) * this.k;
        const sc = s.alive ? new THREE.Vector3(s.shape ? r * 1.4 : r, 1, s.shape ? r * 0.25 : r) : new THREE.Vector3(0, 0, 0);
        q.setFromAxisAngle(up, s.rot);
        mtx.compose(new THREE.Vector3(p.x, THICK + 0.0045, p.y), q, sc);
        f.dust.setMatrixAt(i, mtx);
        mtx.compose(new THREE.Vector3(p.x + 0.004, THICK + 0.0007, p.y + 0.003), q, sc.clone().multiplyScalar(1.1));
        f.dustShadow.setMatrixAt(i, mtx);
      });
      f.dust.instanceMatrix.needsUpdate = true;
      f.dustShadow.instanceMatrix.needsUpdate = true;
    }
    this.needsRender = true;
  }

  /** Lift sets how high a fragment floats (0 = seated). */
  setLift(frag: 0 | 1, lift: number) {
    const f = this.frags[frag];
    if (f) f.liftTarget = lift;
    this.animating = Math.max(this.animating, 1);
  }

  private updatePose() {
    const b = this.frags[1];
    const pose = this.wb.pose;
    if (b && pose) {
      const c = this.imgToPlane(0, 0);
      const cos = Math.cos(pose.a);
      const sin = Math.sin(pose.a);
      // plane_out = R·P + (c − R·c + k·t)
      const rcx = cos * c.x - sin * c.y;
      const rcy = sin * c.x + cos * c.y;
      b.group.rotation.y = -pose.a;
      b.group.position.x = c.x - rcx + this.k * pose.tx;
      b.group.position.z = c.y - rcy + this.k * pose.ty;
    }
    const pin = this.wb.pin;
    this.pinMarker.visible = !!pin;
    if (pin) {
      const p = this.imgToPlane(pin[0], pin[1]);
      this.pinMarker.position.set(p.x, THICK + 0.03, p.y);
    }
    this.needsRender = true;
  }

  /* ================================================================ overlays */

  showSource(world: Vec2 | null) {
    this.sourceMarker.visible = !!world;
    if (world) {
      const p = this.imgToPlane(world[0], world[1]);
      this.sourceMarker.position.set(p.x, THICK + 0.02, p.y);
    }
    this.needsRender = true;
  }

  showCursor(world: Vec2 | null, radiusPx = 0, color = '#ffffff') {
    this.cursor.visible = !!world && radiusPx > 0;
    if (world) {
      const p = this.imgToPlane(world[0], world[1]);
      this.cursor.position.set(p.x, THICK + 0.015, p.y);
      this.cursor.scale.setScalar(radiusPx * this.k);
      (this.cursor.material as THREE.MeshBasicMaterial).color.set(color);
    }
    this.needsRender = true;
  }

  /** Dashed outline of the chosen evidence region plus hatching over "colour unknown" areas. */
  showRegions(active: number | null) {
    const ed = this.wb.ed;
    if (!ed.colorize) return;
    if (!this.overlayCanvas) {
      this.overlayCanvas = makeCanvas(this.PW, this.PH);
      const tex = new THREE.CanvasTexture(this.overlayCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const geo = new THREE.PlaneGeometry(this.printW, this.printH);
      this.overlay = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      this.overlay.rotation.x = -Math.PI / 2;
      this.overlay.position.y = THICK + 0.002;
      this.overlay.renderOrder = 5;
      this.printGroup.add(this.overlay);
    }
    const x = ctx2d(this.overlayCanvas);
    x.clearRect(0, 0, this.PW, this.PH);
    if (active === null) {
      this.overlay!.visible = false;
      this.needsRender = true;
      return;
    }
    this.overlay!.visible = true;
    const toPx = ([u, v]: Vec2): Vec2 => [u * this.wb.w + this.m, v * this.wb.prep.photoHeight + this.m];
    const trace = (poly: Vec2[]) => {
      x.beginPath();
      poly.forEach((p, i) => {
        const [px, py] = toPx(p);
        if (i) x.lineTo(px, py);
        else x.moveTo(px, py);
      });
      x.closePath();
    };
    // hatch unknown
    const hatch = makeCanvas(16, 16);
    const hx = ctx2d(hatch);
    hx.strokeStyle = 'rgba(255,255,255,0.32)';
    hx.lineWidth = 2;
    hx.beginPath();
    hx.moveTo(0, 16);
    hx.lineTo(16, 0);
    hx.stroke();
    const pattern = x.createPattern(hatch, 'repeat');
    for (const u of ed.colorize.unknown) {
      trace(u.polygon);
      x.fillStyle = pattern ?? 'rgba(255,255,255,0.15)';
      x.fill();
    }
    const reg = ed.colorize.regions[active];
    if (reg) {
      trace(reg.polygon);
      x.setLineDash([10, 7]);
      x.lineWidth = 3;
      x.strokeStyle = 'rgba(20,18,26,0.85)';
      x.stroke();
      x.setLineDash([10, 7]);
      x.lineDashOffset = 8;
      x.lineWidth = 2;
      x.strokeStyle = PALETTE.coral;
      x.stroke();
    }
    ((this.overlay!.material as THREE.MeshBasicMaterial).map as THREE.Texture).needsUpdate = true;
    this.needsRender = true;
  }

  /* ================================================================ tools */

  hold(tool: HeldTool) {
    if (this.held === tool) return;
    this.held = tool;
    if (this.rigModel) this.rig.remove(this.rigModel);
    this.rigModel = null;
    if (tool) {
      const inner = this.models[TOOL_MODEL[tool]].clone();
      // the tool's shadow on the print is drawn as a soft blob instead
      inner.traverse((o) => (o.castShadow = false));
      const holder = new THREE.Group();
      holder.add(inner);
      holder.scale.setScalar(TOOL_SCALE[tool]);
      // models are authored grip at the origin, tip at +Y
      if (!HELD_FLAT.includes(tool)) holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), TIP_DIR);
      else holder.rotation.y = tool === 'glove' ? 0.35 : -0.6;
      this.rigModel = holder;
      this.rig.add(holder);
    }
    this.rig.visible = false;
    this.toolShadow.visible = false;
    this.needsRender = true;
  }

  /**
   * How far the held tool must rise to clear the paper under it.
   * A tilted print, or one tilted piece of a torn print, lifts an edge above the bench plane the tool is aimed on.
   */
  private rigLift() {
    if (!this.held) return 0;
    const fronts = this.frags.map((f) => f.front);
    const flat = HELD_FLAT.includes(this.held);
    // a flat-held tool keeps its clearance over its whole footprint; any other tool keeps its tip on the paper
    const clearance = !flat ? 0 : this.held === 'glove' ? 0.12 : 0.2;
    const base = flat ? this.rigTarget : this.rigTarget.clone().addScaledVector(TIP_DIR, TIP[this.held] * TOOL_SCALE[this.held]);
    const r = 0.17;
    const spots = flat ? ([[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]] as const) : ([[0, 0]] as const);
    let top = -Infinity;
    for (const [dx, dz] of spots) {
      this.dropRay.set(new THREE.Vector3(base.x + dx, base.y + 2, base.z + dz), DOWN);
      const hit = this.dropRay.intersectObjects(fronts, false)[0];
      if (hit) top = Math.max(top, hit.point.y);
    }
    return Math.max(0, top + clearance - base.y);
  }

  /** Moves the held tool so its tip sits over a print-space image point. */
  aimTool(world: Vec2 | null, pressed: boolean) {
    if (!this.held || !this.rigModel || !world) {
      this.rig.visible = false;
      this.toolShadow.visible = false;
      this.needsRender = true;
      return;
    }
    const p = this.imgToPlane(world[0], world[1]);
    this.printGroup.updateMatrixWorld();
    const tip = this.printGroup.localToWorld(new THREE.Vector3(p.x, THICK, p.y));
    this.rigPressTarget = pressed ? 1 : 0;
    if (HELD_FLAT.includes(this.held)) {
      this.rigTarget.copy(tip).add(new THREE.Vector3(0, this.held === 'glove' ? 0.12 : 0.2, 0));
    } else {
      const len = TIP[this.held] * TOOL_SCALE[this.held];
      this.rigTarget.copy(tip).addScaledVector(TIP_DIR, -len);
    }
    if (!this.rig.visible) {
      this.rig.position.copy(this.rigTarget);
      this.rig.position.y += 0.06;
    }
    this.rig.visible = true;
    this.animating = Math.max(this.animating, 1);
    this.needsRender = true;
  }

  /** Expanding ring of air on the print. */
  ringFx(world: Vec2, radiusPx: number, color = '#ffffff') {
    const p = this.imgToPlane(world[0], world[1]);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: this.ringTex, color, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(p.x, THICK + 0.012, p.y);
    mesh.renderOrder = 9;
    this.printGroup.add(mesh);
    this.rings.push({ mesh, life: 1, size: radiusPx * this.k * 2.3 });
    this.animating = Math.max(this.animating, 1);
  }

  /** Burst of sparkles for a job done well. */
  sparkle(world: Vec2, count = 10, spread = 0.5, color = '#fff3c4') {
    const p = this.imgToPlane(world[0], world[1]);
    this.printGroup.updateMatrixWorld();
    const origin = this.printGroup.localToWorld(new THREE.Vector3(p.x, THICK + 0.03, p.y));
    for (let i = 0; i < count; i++) {
      const mat = this.sparkMat.clone();
      mat.color.set(color);
      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(origin);
      sprite.renderOrder = 20;
      const a = Math.random() * Math.PI * 2;
      const v = spread * (0.5 + Math.random());
      this.scene.add(sprite);
      this.sparks.push({ sprite, vel: new THREE.Vector3(Math.cos(a) * v, 0.5 + Math.random() * 0.7, Math.sin(a) * v), life: 0.7 + Math.random() * 0.5, size: 0.05 + Math.random() * 0.07 });
    }
    this.animating = Math.max(this.animating, 1);
  }

  /** Little hop of the print, for a seated tear or a stamp. */
  bumpPrint(amount = 1) {
    this.bump = amount;
    this.animating = Math.max(this.animating, 1);
  }

  /** Bulb squeeze plus flecks blown off the print. */
  puffFx(world: Vec2, lifted: Speck[]) {
    this.squeeze = 1;
    this.ringFx(world, 55);
    const origin = this.imgToPlane(world[0], world[1]);
    this.printGroup.updateMatrixWorld();
    for (const s of lifted) {
      const sp = this.wb.speckWorld(s);
      const p = this.imgToPlane(sp[0], sp[1]);
      const pos = this.printGroup.localToWorld(new THREE.Vector3(p.x, THICK + 0.005, p.y));
      const dir = new THREE.Vector3(p.x - origin.x, 0, p.y - origin.y);
      if (dir.lengthSq() < 1e-6) dir.set(Math.random() - 0.5, 0, Math.random() - 0.5);
      dir.normalize();
      this.flyers.push({
        pos,
        vel: dir.multiplyScalar(0.9 + Math.random() * 0.8).add(new THREE.Vector3(0, 0.5 + Math.random() * 0.6, 0)),
        life: 1,
        size: (s.size / 2) * this.k,
        rot: s.rot,
      });
    }
    this.animating = Math.max(this.animating, 1);
  }

  /* ================================================================ tool roll */

  /** Lays the given tools out on cloth rolls beside the print. */
  setRack(tools: RackTool[], active: string, done: Iterable<string> = []) {
    this.rackTools = tools;
    this.rackActive = active;
    this.rackDone = new Set(done);
    this.buildRack();
    this.applyCamera();
  }

  /**
   * On a wide stage the tools lie in two short columns either side of the print,
   * so the print keeps its height. On a tall stage they lie in one row below it.
   */
  private buildRack() {
    for (const c of this.cloths) {
      c.mesh.geometry.dispose();
      c.tex.dispose();
    }
    this.rackGroup.clear();
    this.cloths = [];
    const tools = this.rackTools;
    const n = tools.length;
    const side = this.rackSide;
    const plan: { slot: Box; tag: Box; cloth: number; turn: number }[] = [];
    const boxes: Box[] = [];
    if (side) {
      const rowD = 0.46;
      // on a phone a short roll goes in one column, and the width it saves goes to the print
      const left = this.layout.W < 620 && n <= 3 ? n : Math.ceil(n / 2);
      const column = (count: number, x0: number, turn: number, cloth: number, first: number) => {
        if (!count) return;
        const d = count * rowD + 0.1;
        boxes.push({ x0, x1: x0 + SIDE_W, z0: -d / 2, z1: d / 2 });
        for (let r = 0; r < count; r++) {
          const z0 = -d / 2 + 0.05 + r * rowD;
          plan[first + r] = {
            slot: { x0: x0 + 0.04, x1: x0 + SIDE_W - 0.04, z0, z1: z0 + rowD },
            tag: { x0: x0 + 0.1, x1: x0 + SIDE_W - 0.1, z0: z0 + rowD - 0.155, z1: z0 + rowD - 0.025 },
            cloth,
            turn,
          };
        }
      };
      const edge = this.printW / 2 + RACK_GAP;
      column(left, -edge - SIDE_W, -Math.PI / 2, 0, 0);
      column(n - left, edge, Math.PI / 2, 1, left);
    } else {
      const slotW = 0.37;
      const depth = 0.84;
      const w = n * slotW + 0.14;
      // close under the print: on a phone every bit of height goes to the picture
      const z0 = this.printH / 2 + 0.24;
      boxes.push({ x0: -w / 2, x1: w / 2, z0, z1: z0 + depth });
      for (let i = 0; i < n; i++) {
        const x0 = -w / 2 + 0.07 + i * slotW;
        plan[i] = {
          slot: { x0, x1: x0 + slotW, z0: z0 + 0.04, z1: z0 + depth - 0.04 },
          tag: { x0: x0 + 0.015, x1: x0 + slotW - 0.015, z0: z0 + depth - 0.245, z1: z0 + depth - 0.105 },
          cloth: 0,
          turn: 0,
        };
      }
    }
    this.cloths = boxes.map((box) => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round((box.x1 - box.x0) * RACK_PPU);
      canvas.height = Math.round((box.z1 - box.z0) * RACK_PPU);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(box.x1 - box.x0, box.z1 - box.z0),
        toon('#ffffff', { map: tex, gradientMap: groundGradient(), transparent: true }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set((box.x0 + box.x1) / 2, 0.006, (box.z0 + box.z1) / 2);
      mesh.receiveShadow = true;
      this.rackGroup.add(mesh);
      return { box, canvas, tex, mesh };
    });
    this.rackBox = boxes.reduce(
      (u, b) => ({ x0: Math.min(u.x0, b.x0), x1: Math.max(u.x1, b.x1), z0: Math.min(u.z0, b.z0), z1: Math.max(u.z1, b.z1) }),
      { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity },
    );

    this.rack = tools.map((t, i) => {
      const { slot, tag, cloth, turn } = plan[i]!;
      const pose = new THREE.Group();
      pose.add(this.models[t.model].clone());
      if (t.model === 'loupe') pose.rotation.y = -Math.PI / 2;
      else if (!FLAT_MODELS.includes(t.model)) pose.rotation.x = -Math.PI / 2;
      const obj = new THREE.Group();
      obj.add(pose);
      // laid toward the print, with a little disorder as if put down by hand
      obj.rotation.y = turn + ((i * 37) % 7 - 3) * 0.03;
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      // the tool gets the slot above its name tag
      const availW = slot.x1 - slot.x0 - 0.06;
      const availD = tag.z0 - slot.z0 - 0.04;
      const sc = Math.min(availW / size.x, availD / size.z);
      obj.scale.setScalar(sc);
      const baseY = 0.012 - box.min.y * sc;
      obj.position.set((slot.x0 + slot.x1) / 2 - c.x * sc, baseY, (slot.z0 + tag.z0) / 2 - c.z * sc);
      this.rackGroup.add(obj);
      return { ...t, obj, baseY, lift: 0, slot, tag, cloth };
    });
    this.drawRack();
    this.animating = Math.max(this.animating, 1);
    this.needsRender = true;
  }

  setRackState(active: string, done: Iterable<string>) {
    this.rackActive = active;
    this.rackDone = new Set(done);
    this.drawRack();
    this.animating = Math.max(this.animating, 1);
    this.needsRender = true;
  }

  /** Cloth, stitching and a name tag under each tool; the tag shows what is in hand and what is proofed. */
  private drawRack() {
    const u = RACK_PPU;
    this.cloths.forEach((cl, ci) => {
      const c = cl.canvas;
      const x = c.getContext('2d');
      if (!x) return;
      const W = c.width;
      const H = c.height;
      x.clearRect(0, 0, W, H);
      const round = (rx: number, ry: number, rw: number, rh: number, r: number) => {
        x.beginPath();
        x.roundRect(rx, ry, rw, rh, r);
      };
      round(3, 3, W - 6, H - 6, 16);
      x.fillStyle = '#ead8b2';
      x.fill();
      x.save();
      x.clip();
      x.globalAlpha = 0.07;
      x.strokeStyle = '#6b4a2a';
      x.lineWidth = 1;
      for (let i = 0; i < W + H; i += 5) {
        x.beginPath();
        x.moveTo(i, 0);
        x.lineTo(i - H, H);
        x.stroke();
      }
      x.restore();
      round(3, 3, W - 6, H - 6, 16);
      x.lineWidth = 5;
      x.strokeStyle = '#4a2414';
      x.stroke();
      round(12, 12, W - 24, H - 24, 10);
      x.setLineDash([9, 7]);
      x.lineWidth = 2.5;
      x.strokeStyle = 'rgba(122,78,44,0.75)';
      x.stroke();
      x.setLineDash([]);
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      for (const t of this.rack) {
        if (t.cloth !== ci) continue;
        const tx = (t.tag.x0 - cl.box.x0) * u;
        const ty = (t.tag.z0 - cl.box.z0) * u;
        const tw = (t.tag.x1 - t.tag.x0) * u;
        const th = (t.tag.z1 - t.tag.z0) * u;
        const on = t.key === this.rackActive;
        const done = this.rackDone.has(t.key);
        round(tx, ty, tw, th, 9);
        x.fillStyle = done ? '#bfe0b4' : on ? '#ffd24a' : '#fff7e2';
        x.fill();
        x.lineWidth = 3.5;
        x.strokeStyle = '#4a2414';
        x.stroke();
        x.fillStyle = done ? '#2f7a40' : '#3b2418';
        let size = 23;
        const text = done ? `✓ ${t.label}` : t.label;
        do {
          x.font = `${size}px "Patrick Hand", "Comic Sans MS", cursive`;
          size -= 1;
        } while (x.measureText(text).width > tw - 10 && size > 11);
        x.fillText(text, tx + tw / 2, ty + th / 2 + 1);
      }
      cl.tex.needsUpdate = true;
    });
  }

  private deskPoint(clientX: number, clientY: number) {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const p = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.012), p) ? p : null;
  }

  /** The tool on the roll under the pointer, if any. */
  rackAt(clientX: number, clientY: number): string | null {
    const p = this.deskPoint(clientX, clientY);
    if (!p) return null;
    return this.rack.find((t) => p.x >= t.slot.x0 && p.x <= t.slot.x1 && p.z >= t.slot.z0 && p.z <= t.slot.z1)?.key ?? null;
  }

  hoverRack(key: string | null) {
    if (this.rackHover === key) return;
    this.rackHover = key;
    this.animating = Math.max(this.animating, 1);
    this.needsRender = true;
  }

  private toScreen(v: THREE.Vector3) {
    const r = this.canvas.getBoundingClientRect();
    const q = v.clone().project(this.camera);
    return { x: ((q.x + 1) / 2) * r.width, y: ((1 - q.y) / 2) * r.height };
  }

  private screenBox(x0: number, x1: number, z0: number, z1: number) {
    const pts = [[x0, z0], [x1, z0], [x0, z1], [x1, z1]].map(([px, pz]) => this.toScreen(new THREE.Vector3(px, 0.012, pz)));
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }

  /** Screen rectangle of the tool roll. */
  rackRect() {
    const b = this.rackBox;
    return this.screenBox(b.x0, b.x1, b.z0, b.z1);
  }

  /** Where a tool's tip card goes: outside a side roll, above a bottom one. */
  rackAnchor(key: string): { x: number; y: number; side: 'left' | 'right' | 'top' } | null {
    const t = this.rack.find((r) => r.key === key);
    if (!t) return null;
    const midX = (t.slot.x0 + t.slot.x1) / 2;
    const midZ = (t.slot.z0 + t.slot.z1) / 2;
    if (!this.rackSide) return { ...this.toScreen(new THREE.Vector3(midX, 0.12, t.slot.z0)), side: 'top' };
    const left = midX < 0;
    return { ...this.toScreen(new THREE.Vector3(left ? t.slot.x0 - 0.07 : t.slot.x1 + 0.07, 0.02, midZ)), side: left ? 'left' : 'right' };
  }

  /* ================================================================ camera / handling */

  /** Screen rectangle of the print lying flat. */
  frame() {
    return this.screenBox(-this.printW / 2, this.printW / 2, -this.printH / 2, this.printH / 2);
  }

  setLayout(x: number, y: number, w: number, h: number) {
    const W = this.canvas.parentElement?.clientWidth ?? window.innerWidth;
    const H = this.canvas.parentElement?.clientHeight ?? window.innerHeight;
    this.layout = { x, y, w: Math.max(80, w), h: Math.max(80, h), W, H };
    this.renderer.setSize(W, H, false);
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    const side = this.layout.w / this.layout.h > 1.3;
    if (side !== this.rackSide) {
      this.rackSide = side;
      if (this.rackTools.length) this.buildRack();
    }
    this.applyCamera();
  }

  private applyCamera() {
    const { x, y, w, h, W, H } = this.layout;
    const tilt = CAM_TILT;
    const fov = this.camera.fov * (Math.PI / 180);
    // on a roomy screen pull back far enough to see the mat edge and the desk around it
    const roomy = w > 560;
    const padX = roomy ? 0.7 : 0.3;
    const padZ = roomy ? 0.8 : 0.3;
    const has = this.rack.length > 0;
    const zTop = -(this.printH + padZ) / 2;
    const zBot = Math.max((this.printH + padZ) / 2, has ? this.rackBox.z1 + 0.07 : 0);
    const xR = Math.max((this.printW + padX) / 2, has ? this.rackBox.x1 + 0.1 : 0);
    const xL = Math.min(-(this.printW + padX) / 2, has ? this.rackBox.x0 - 0.1 : 0);
    const hx = (xR - xL) / 2;
    // a roll on one side only pulls the framed area off the print's centre
    const cx0 = (xR + xL) / 2 / this.zoom;
    const hz = (zBot - zTop) / 2;
    // the framed area is the print plus the tool roll, so its centre sits below the print's
    const cz = (zBot + zTop) / 2 / this.zoom;
    const cw = hx * 2;
    const ch = hz * 2 * Math.cos(tilt) + THICK;
    const tanH = Math.tan(fov / 2);
    this.camera.aspect = W / H;
    this.camera.clearViewOffset();
    // Analytic first guess, then refine by measuring the projected corners:
    // under perspective the near edge of a tilted area looms larger.
    let D = (H / (2 * tanH)) * Math.max(cw / w, ch / h);
    const corners = [-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => [0, THICK].map((y) => new THREE.Vector3(sx * hx, y, sz * hz))));
    const v = new THREE.Vector3();
    for (let it = 0; it < 4; it++) {
      this.camera.position.set(0, D * Math.cos(tilt), D * Math.sin(tilt));
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      this.camera.updateProjectionMatrix();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const c of corners) {
        v.copy(c).project(this.camera);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      }
      const k = Math.max(((x1 - x0) / 2) * W / w, ((y1 - y0) / 2) * H / h);
      if (Math.abs(k - 1) < 0.01) break;
      D *= k;
    }
    const dist = D / this.zoom;
    const target = new THREE.Vector3(this.pan.x + cx0, 0, this.pan.y + cz);
    this.camera.position.set(target.x, target.y + dist * Math.cos(tilt), target.z + dist * Math.sin(tilt));
    this.camera.lookAt(target);
    const cx = x + w / 2;
    const cy = y + h / 2;
    this.camera.setViewOffset(W, H, W / 2 - cx, H / 2 - cy, W, H);
    this.camera.updateProjectionMatrix();
    this.needsRender = true;
  }

  setZoom(z: number, focus: Vec2 | null = null) {
    const prev = this.zoom;
    this.zoom = Math.min(4, Math.max(1, z));
    if (focus && this.zoom > prev) {
      const p = this.imgToPlane(focus[0], focus[1]);
      const t = (this.zoom - prev) / this.zoom;
      this.pan.x += (p.x - this.pan.x) * t;
      this.pan.y += (p.y - this.pan.y) * t;
    }
    if (this.zoom === 1) this.pan.set(0, 0);
    this.clampPan();
    this.applyCamera();
  }

  getZoom() {
    return this.zoom;
  }

  /** Zooms while keeping the point of the print under the given screen position where it is. */
  zoomAt(z: number, clientX: number, clientY: number) {
    const before = this.pickPlane(clientX, clientY);
    this.setZoom(z);
    if (!before || this.zoom === 1) return;
    // measure where that point went, and slide it back under the pointer
    for (let i = 0; i < 2; i++) {
      this.camera.updateMatrixWorld();
      const after = this.pickPlane(clientX, clientY);
      if (!after) return;
      const p0 = this.imgToPlane(before[0], before[1]);
      const p1 = this.imgToPlane(after[0], after[1]);
      this.pan.x += p0.x - p1.x;
      this.pan.y += p0.y - p1.y;
      this.clampPan();
      this.applyCamera();
    }
  }

  panBy(dxPx: number, dyPx: number) {
    const fov = this.camera.fov * (Math.PI / 180);
    const dist = this.camera.position.distanceTo(new THREE.Vector3(this.pan.x, 0, this.pan.y));
    const ppu = this.layout.H / (2 * dist * Math.tan(fov / 2));
    this.pan.x -= dxPx / ppu;
    this.pan.y -= dyPx / ppu / Math.cos(CAM_TILT);
    this.clampPan();
    this.applyCamera();
  }

  private clampPan() {
    const lim = (1 - 1 / this.zoom) * 0.6;
    this.pan.x = Math.max(-this.printW * lim, Math.min(this.printW * lim, this.pan.x));
    this.pan.y = Math.max(-this.printH * lim, Math.min(this.printH * lim, this.pan.y));
  }

  /** Inspection tilt in degrees (x: forward/back, y: left/right). */
  setTilt(x: number, y: number) {
    // decided as the tilt starts, so the pieces never change their mind halfway
    if (!this.tiltTarget.x && !this.tiltTarget.y && !this.tilt.x && !this.tilt.y) this.split = this.inTwo();
    this.tiltTarget.set(Math.max(-15, Math.min(15, x)), Math.max(-22, Math.min(22, y)));
    this.animating = Math.max(this.animating, 1);
  }

  /** True while a torn print's loose piece is not seated against the other. */
  private inTwo() {
    const pose = this.wb.pose;
    if (this.frags.length < 2 || !pose) return false;
    return Math.max(...this.wb.landmarkErrors()) > 0.012 || Math.abs(pose.a) > (2.5 * Math.PI) / 180;
  }

  getTilt() {
    return this.tiltTarget.clone();
  }

  /* ================================================================ picking */

  private ndc(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  /** What part of the print is under the pointer, if any. */
  pick(clientX: number, clientY: number): Hit | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    this.printGroup.updateMatrixWorld(true);
    const hits = this.raycaster.intersectObjects(
      this.frags.map((f) => f.front),
      false,
    );
    const hit = hits[0];
    if (!hit || !hit.uv) return null;
    const frag = this.frags.findIndex((f) => f.front === hit.object) as 0 | 1;
    const lx = hit.uv.x * this.PW - this.m;
    const ly = (1 - hit.uv.y) * this.PH - this.m;
    const world = frag === 1 && this.wb.pose ? applyPose(this.wb.pose, lx, ly) : ([lx, ly] as Vec2);
    return { local: [lx, ly], world, frag };
  }

  /** Print-space image point under the pointer, even off the paper (for drags). */
  pickPlane(clientX: number, clientY: number): Vec2 | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    this.printGroup.updateMatrixWorld(true);
    const n = new THREE.Vector3(0, 1, 0).applyQuaternion(this.printGroup.getWorldQuaternion(new THREE.Quaternion()));
    const o = this.printGroup.localToWorld(new THREE.Vector3(0, THICK, 0));
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, o);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, p)) return null;
    const local = this.printGroup.worldToLocal(p);
    return this.planeToImg(local.x, local.z);
  }

  /** Screen position of a print-space image point (for DOM callouts). */
  project(world: Vec2): { x: number; y: number } {
    const p = this.imgToPlane(world[0], world[1]);
    this.printGroup.updateMatrixWorld(true);
    const v = this.printGroup.localToWorld(new THREE.Vector3(p.x, THICK, p.y)).project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height };
  }

  /** Renders a model to a data URL for the tool tray. */
  iconFor(name: ModelName, size = 160): string {
    const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight('#fff4e2', '#b9764a', 1.5));
    const key = new THREE.DirectionalLight('#fff0dc', 2.0);
    key.position.set(-2, 4, 3);
    scene.add(key);
    const obj = this.models[name].clone();
    const holder = new THREE.Group();
    holder.add(obj);
    if (name === 'loupe') {
      holder.rotation.x = Math.PI / 2.4;
      holder.rotation.z = -0.5;
    } else {
      holder.rotation.z = -Math.PI / 4.5;
      holder.rotation.x = 0.25;
    }
    scene.add(holder);
    const box = new THREE.Box3().setFromObject(holder);
    const c = box.getCenter(new THREE.Vector3());
    const sz = box.getSize(new THREE.Vector3());
    const s = Math.max(sz.x, sz.y) + sz.z * 0.3;
    const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
    cam.position.set(c.x, c.y, c.z + s * 2.05);
    cam.lookAt(c);
    const prevTarget = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(rt);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.render(scene, cam);
    const px = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.setClearColor(0x000000, 1);
    rt.dispose();
    const cv = makeCanvas(size, size);
    const img = ctx2d(cv).createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx2d(cv).putImageData(img, 0, 0);
    return cv.toDataURL();
  }

  /* ================================================================ loop */

  invalidate() {
    this.needsRender = true;
  }

  private loop(t: number) {
    if (this.disposed) return;
    const dt = Math.min(0.05, (t - this.lastT) / 1000);
    this.lastT = t;
    let moving = false;
    const ease = (cur: number, target: number, rate: number) => {
      const n = cur + (target - cur) * Math.min(1, dt * rate);
      if (Math.abs(n - target) > 1e-4) moving = true;
      return Math.abs(n - target) < 1e-4 ? target : n;
    };

    // an unread note tag gives a short wiggle every so often
    if (this.noteTag?.visible && this.noteUnread) {
      this.noteT += dt;
      const ph = (this.noteT % 1.8) / 1.8;
      const k = ph > 0.65 ? Math.sin(((ph - 0.65) / 0.35) * Math.PI * 3) * (1 - (ph - 0.65) / 0.35) : 0;
      this.noteTag.rotation.y = 0.09 + k * 0.16;
      this.noteTag.scale.setScalar(1 + Math.abs(k) * 0.1);
      this.needsRender = true;
    }

    // tilt
    this.tilt.x = ease(this.tilt.x, this.tiltTarget.x, 10);
    this.tilt.y = ease(this.tilt.y, this.tiltTarget.y, 10);
    const tx = (this.tilt.x * Math.PI) / 180;
    const ty = (this.tilt.y * Math.PI) / 180;
    const split = this.split;
    this.printGroup.rotation.set(split ? 0 : tx, 0, split ? 0 : ty);
    // the lowest corner drops by both tilts together: lift the print so it never cuts into the mat
    const reach = (Math.abs(Math.sin(tx)) * this.printH + Math.abs(Math.sin(ty)) * this.printW) / 2;
    this.bump = ease(this.bump, 0, 9);
    const hop = Math.sin(Math.min(1, this.bump) * Math.PI) * 0.05;
    this.printGroup.position.y = 0.004 + reach * (split ? 0.6 : 1) + hop;

    // fragments lift; each shadow is the piece itself projected onto the mat along the light,
    // so it tilts, slides and turns over with the print
    this.printGroup.updateMatrixWorld(true);
    for (const f of this.frags) {
      f.lift = ease(f.lift, f.liftTarget, 12);
      f.group.position.y = f.lift;
      // a loose piece turns about its own middle: R about c is R with the offset c − R·c
      f.group.updateMatrix();
      const c = f.centre.clone().applyMatrix4(f.group.matrix);
      f.pivot.rotation.set(split ? tx : 0, 0, split ? ty : 0);
      f.pivot.position.copy(c).sub(c.clone().applyEuler(f.pivot.rotation));
      f.pivot.updateMatrixWorld(true);
      f.shadow.matrix.multiplyMatrices(SHADOW_PROJ, f.group.matrixWorld);
      f.shadow.matrixWorldNeedsUpdate = true;
      // dust shadows slide further when the light rakes across
      const rake = 1 + Math.abs(this.tilt.y) * 0.18 + Math.abs(this.tilt.x) * 0.18;
      f.dustShadow.position.set(0.004 * (rake - 1) * Math.sign(this.tilt.y || 1), 0, 0.003 * (rake - 1));
      (f.dustShadow.material as THREE.MeshBasicMaterial).opacity = Math.min(0.7, 0.35 + (rake - 1) * 0.06);
    }

    // held tool: follows tightly, leans into the motion, dips when pressed
    if (this.rig.visible) {
      this.rigPress = ease(this.rigPress, this.rigPressTarget, 20);
      const hover = (1 - this.rigPress) * (this.held === 'loupe' ? 0.02 : this.held === 'glove' ? 0.06 : 0.085);
      const target = this.rigTarget.clone().add(new THREE.Vector3(0, hover + this.rigLift(), 0));
      const before = this.rig.position.clone();
      if (this.rig.position.distanceToSquared(target) > 1e-7) moving = true;
      this.rig.position.lerp(target, Math.min(1, dt * 34));
      const v = this.rig.position.clone().sub(before).divideScalar(Math.max(dt, 1e-3));
      this.rigVel.lerp(v, Math.min(1, dt * 12));
      if (this.rigVel.lengthSq() > 1e-5) moving = true;
      this.rig.rotation.set(THREE.MathUtils.clamp(this.rigVel.z * 0.12, -0.3, 0.3), 0, THREE.MathUtils.clamp(-this.rigVel.x * 0.12, -0.3, 0.3));
      this.squeeze = ease(this.squeeze, 0, 9);
      const inner = this.rigModel?.children[0];
      if (inner) inner.scale.set(1 + this.squeeze * 0.16, 1 - this.squeeze * 0.14, 1 + this.squeeze * 0.16);
      // soft shadow under the tool, sliding out as it lifts
      if (this.held && !HELD_FLAT.includes(this.held)) {
        const len = TIP[this.held] * TOOL_SCALE[this.held];
        const tipNow = this.rig.position.clone().addScaledVector(TIP_DIR, len);
        const lift = Math.max(0, tipNow.y - THICK);
        const dir = new THREE.Vector2(-TIP_DIR.x, -TIP_DIR.z).normalize();
        const sl = len * 0.95;
        const wid = this.held === 'bulb' ? 0.3 : this.held === 'brush' ? 0.16 : 0.09;
        this.toolShadow.visible = true;
        this.toolShadow.scale.set(sl, wid + lift * 0.5, 1);
        this.toolShadow.position.set(tipNow.x + dir.x * sl * 0.5 + lift * 0.7, this.printGroup.position.y + THICK + 0.004, tipNow.z + dir.y * sl * 0.5 + lift * 0.5);
        this.toolShadow.rotation.z = -Math.atan2(dir.y, dir.x);
        (this.toolShadow.material as THREE.MeshBasicMaterial).opacity = 0.34 - Math.min(0.14, lift * 1.4);
      } else this.toolShadow.visible = false;
    }

    // tools on the roll rise to the pointer; the one in hand leaves its place while it is over the print
    for (const t of this.rack) {
      const on = t.key === this.rackActive;
      const want = this.rackDone.has(t.key) ? 0 : t.key === this.rackHover ? 0.09 : on ? 0.05 : 0;
      t.lift = ease(t.lift, want, 14);
      t.obj.position.y = t.baseY + t.lift;
      t.obj.visible = !(on && this.held !== null && this.rig.visible);
    }

    // rings of air and sparkles
    if (this.rings.length) {
      moving = true;
      this.rings = this.rings.filter((r) => {
        r.life -= dt * 2.6;
        if (r.life <= 0) {
          this.printGroup.remove(r.mesh);
          r.mesh.geometry.dispose();
          (r.mesh.material as THREE.Material).dispose();
          return false;
        }
        const t = 1 - r.life;
        r.mesh.scale.setScalar(r.size * (0.25 + 0.75 * (1 - Math.pow(1 - t, 3))));
        (r.mesh.material as THREE.MeshBasicMaterial).opacity = r.life * 0.55;
        return true;
      });
    }
    if (this.sparks.length) {
      moving = true;
      this.sparks = this.sparks.filter((sp) => {
        sp.life -= dt;
        if (sp.life <= 0) {
          this.scene.remove(sp.sprite);
          sp.sprite.material.dispose();
          return false;
        }
        sp.vel.y -= dt * 1.1;
        sp.sprite.position.addScaledVector(sp.vel, dt);
        const k = Math.min(1, sp.life * 2.5);
        sp.sprite.scale.setScalar(sp.size * (0.4 + k));
        sp.sprite.material.opacity = k;
        sp.sprite.material.rotation += dt * 3;
        return true;
      });
    }

    // flying flecks
    if (this.flyers.length) {
      moving = true;
      const mtx = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      let n = 0;
      this.flyers = this.flyers.filter((fl) => (fl.life -= dt * 1.4) > 0);
      for (const fl of this.flyers) {
        fl.vel.y -= dt * 0.6;
        fl.pos.addScaledVector(fl.vel, dt);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (fl.rot += dt * 4));
        const s = fl.size * (0.5 + fl.life * 0.5);
        mtx.compose(fl.pos, q, new THREE.Vector3(s, 1, s));
        if (n < 96) this.flyMesh.setMatrixAt(n++, mtx);
      }
      this.flyMesh.count = n;
      this.flyMesh.instanceMatrix.needsUpdate = true;
      (this.flyMesh.material as THREE.MeshBasicMaterial).opacity = 0.9;
    } else if (this.flyMesh.count) {
      this.flyMesh.count = 0;
      moving = true;
    }

    // the light breathes and dust drifts in it: redrawn a few times a second, not every frame
    if (!this.stillAir && t - this.ambientAt > 66) {
      this.ambientAt = t;
      const s = t / 1000;
      for (const r of this.rays) (r.mesh.material as THREE.MeshBasicMaterial).opacity = r.base * (0.72 + 0.28 * Math.sin(s * 0.35 + r.phase));
      if (this.motes) {
        const attr = this.motes.geometry.getAttribute('position');
        for (let i = 0; i < attr.count; i++) {
          const k = this.moteSeed[i]!;
          attr.setXYZ(
            i,
            this.moteHome[i * 3]! + Math.sin(s * 0.11 + k) * 0.22,
            this.moteHome[i * 3 + 1]! + Math.sin(s * 0.17 + k * 2.3) * 0.16,
            this.moteHome[i * 3 + 2]! + Math.cos(s * 0.09 + k * 1.7) * 0.2,
          );
        }
        attr.needsUpdate = true;
      }
      this.needsRender = true;
    }

    if (this.dirtyPaper) {
      this.paperTex.needsUpdate = true;
      this.dirtyPaper = false;
    }
    if (moving) this.animating = 2;
    if (this.needsRender || this.animating > 0) {
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
      this.onFrame?.();
      if (!moving) this.animating = Math.max(0, this.animating - 1);
    }
    requestAnimationFrame(this.loop);
  }

  dispose() {
    this.disposed = true;
    this.renderer.dispose();
    this.canvas.remove();
  }
}
