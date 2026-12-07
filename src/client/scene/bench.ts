import * as THREE from 'three';
import type { Vec2 } from '../../shared/types';
import type { Speck } from '../engine/damage';
import { ctx2d, makeCanvas } from '../engine/raster';
import type { Workbench } from '../engine/workbench';
import { applyPose } from '../engine/workbench';
import { blobTexture, groundGradient, matTexture, type ModelName, PALETTE, sparkTexture, toon, windowTexture, woodTexture } from './assets';

export type Hit = {
  /** Image pixels in the fragment's own coordinates (what the brush paints). */
  local: Vec2;
  /** Image pixels in print space (pose applied), for puffs, pins, rotation. */
  world: Vec2;
  frag: 0 | 1;
};

export type HeldTool = 'bulb' | 'brush' | 'tweezers' | 'pen' | 'tint' | 'loupe' | null;

const TOOL_MODEL: Record<Exclude<HeldTool, null>, ModelName> = {
  bulb: 'air_bulb',
  brush: 'soft_brush',
  tweezers: 'tweezers',
  pen: 'retouch_pen',
  tint: 'tint_brush',
  loupe: 'loupe',
};

/** Length from model origin to the working tip along +Y, in model units. */
const TIP: Record<Exclude<HeldTool, null>, number> = {
  bulb: 1.47,
  brush: 1.05,
  tweezers: 0.67,
  pen: 1.02,
  tint: 1.04,
  loupe: 0,
};

const PRINT_SIZE = 2;
const THICK = 0.012;
/** Direction a held tool points: down onto the print, leaning like a right hand holds it. */
const TIP_DIR = new THREE.Vector3(-0.6, -0.42, -0.68).normalize();
/** Camera lean from straight-down, in radians. */
const CAM_TILT = (16 * Math.PI) / 180;
const TOOL_SCALE: Record<Exclude<HeldTool, null>, number> = { bulb: 0.46, brush: 0.6, tweezers: 0.85, pen: 0.62, tint: 0.62, loupe: 0.8 };

type Frag = {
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
  private zoom = 1;
  private pan = new THREE.Vector2();
  private tilt = new THREE.Vector2();
  private tiltTarget = new THREE.Vector2();
  private flip = 0;
  private flipTarget = 0;
  private dirtyPaper = false;
  private needsRender = true;
  private animating = 0;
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

    const mw = this.printW + 0.9;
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
    put('Film', right + 0.12, 0, top + 0.45, 0, 0.72);
    put('Ink', right + 0.05, 0, top + 1.2, 0.4, 0.75);
    put('Tape', right + 0.1, 0, 0.35, 0.3, 0.62);
    put('Weight', right - 0.02, 0, mh / 2 - 0.5, 0, 0.62);
    put('Notebook', right + 1.5, -0.03, 0.9, -0.22);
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
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x0b0a14, transparent: true, opacity: 0.16, depthWrite: false });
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
      const sgeo = new THREE.ShapeGeometry(shape, 1);
      for (let l = 0; l < 3; l++) {
        const sm = new THREE.Mesh(sgeo, shadowMat);
        sm.rotation.x = -Math.PI / 2;
        sm.scale.setScalar(1 + l * 0.012);
        sm.renderOrder = -2;
        shadow.add(sm);
      }
      this.shadowGroup.add(shadow);
      this.printGroup.add(group);
      this.frags.push({ group, front, back, dust, dustShadow, shadow, specks, lift: 0, liftTarget: 0 });
    });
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
    // accession slip glued to the reverse
    const sw = W * 0.72;
    const sh = H * 0.62;
    const sx = (W - sw) / 2;
    const sy = (H - sh) / 2;
    x.save();
    x.translate(W / 2, H / 2);
    x.rotate(-0.025);
    x.translate(-W / 2, -H / 2);
    x.fillStyle = '#fbf8f0';
    x.shadowColor = 'rgba(0,0,0,0.12)';
    x.shadowBlur = 6;
    x.fillRect(sx, sy, sw, sh);
    x.shadowBlur = 0;
    // two strips of tape at the top corners
    x.fillStyle = 'rgba(232,196,128,0.85)';
    for (const tx of [sx + sw * 0.08, sx + sw * 0.78]) x.fillRect(tx, sy - sh * 0.035, sw * 0.14, sh * 0.07);
    const ed = this.wb.ed;
    const fs = Math.max(10, Math.round(sh * 0.062));
    x.fillStyle = '#3b2418';
    x.font = `${Math.round(fs * 1.25)}px "Lilita One", sans-serif`;
    x.fillText('THE DAYPRINT ARCHIVE', sx + fs, sy + fs * 2.2);
    x.font = `${Math.round(fs * 0.8)}px "Special Elite", monospace`;
    x.fillStyle = '#6b6570';
    x.fillText(`ACCESSION ${ed.id.toUpperCase()}`, sx + fs, sy + fs * 3.4);
    const lines = [
      ['Medium', ed.slip.medium],
      ['Copy', ed.slip.copy],
      ['Note', ed.slip.clue],
    ];
    let yy = sy + fs * 5;
    x.font = `${Math.round(fs * 0.85)}px "Special Elite", monospace`;
    for (const [label, text] of lines) {
      x.fillStyle = '#8b8490';
      x.fillText(label!.toUpperCase(), sx + fs, yy);
      x.fillStyle = '#3b2418';
      yy = this.wrap(x, text!, sx + fs * 6, yy, sw - fs * 7, fs * 1.15);
      yy += fs * 0.6;
    }
    x.restore();
  }

  private wrap(x: CanvasRenderingContext2D, text: string, left: number, top: number, width: number, lh: number) {
    const words = text.split(' ');
    let line = '';
    let y = top;
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (x.measureText(test).width > width && line) {
        x.fillText(line, left, y);
        line = w;
        y += lh;
      } else line = test;
    }
    if (line) x.fillText(line, left, y);
    return y + lh;
  }

  redrawBack() {
    this.drawBack();
    for (const f of this.frags) {
      const mat = f.back.material as THREE.MeshBasicMaterial;
      if (mat.map) mat.map.needsUpdate = true;
    }
    this.needsRender = true;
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
      if (tool !== 'loupe') holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), TIP_DIR);
      else holder.rotation.y = -0.6;
      this.rigModel = holder;
      this.rig.add(holder);
    }
    this.rig.visible = false;
    this.toolShadow.visible = false;
    this.needsRender = true;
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
    if (this.held === 'loupe') {
      this.rigTarget.copy(tip).add(new THREE.Vector3(0, 0.2, 0));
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

  /* ================================================================ camera / handling */

  /** The screen rectangle the print is fitted into. */
  frame() {
    const { x, y, w, h } = this.layout;
    return { x, y, w, h };
  }

  setLayout(x: number, y: number, w: number, h: number) {
    const W = this.canvas.parentElement?.clientWidth ?? window.innerWidth;
    const H = this.canvas.parentElement?.clientHeight ?? window.innerHeight;
    this.layout = { x, y, w: Math.max(80, w), h: Math.max(80, h), W, H };
    this.renderer.setSize(W, H, false);
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    this.applyCamera();
  }

  private applyCamera() {
    const { x, y, w, h, W, H } = this.layout;
    const tilt = CAM_TILT;
    const fov = this.camera.fov * (Math.PI / 180);
    // on a roomy screen pull back far enough to see the mat edge and the desk around it
    const pad = w > 560 && h > 420 ? 1.25 : 0.34;
    const cw = this.printW + pad;
    const ch = (this.printH + pad * 0.8) * Math.cos(tilt) + THICK;
    const tanH = Math.tan(fov / 2);
    this.camera.aspect = W / H;
    this.camera.clearViewOffset();
    // Analytic first guess, then refine by measuring the projected corners:
    // under perspective the near edge of a tilted print looms larger.
    let D = (H / (2 * tanH)) * Math.max(cw / w, ch / h);
    const hx = cw / 2;
    const hz = (this.printH + pad * 0.8) / 2;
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
    const target = new THREE.Vector3(this.pan.x, 0, this.pan.y);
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
    this.tiltTarget.set(Math.max(-20, Math.min(20, x)), Math.max(-30, Math.min(30, y)));
    this.animating = Math.max(this.animating, 1);
  }

  getTilt() {
    return this.tiltTarget.clone();
  }

  toggleFlip() {
    this.flipTarget = this.flipTarget ? 0 : 1;
    this.animating = Math.max(this.animating, 1);
    return this.flipTarget === 1;
  }

  isFlipped() {
    return this.flipTarget === 1;
  }

  /* ================================================================ picking */

  private ndc(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  /** What part of the print is under the pointer, if any. */
  pick(clientX: number, clientY: number): Hit | null {
    if (this.flipTarget) return null;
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

    // tilt + flip
    this.tilt.x = ease(this.tilt.x, this.tiltTarget.x, 10);
    this.tilt.y = ease(this.tilt.y, this.tiltTarget.y, 10);
    this.flip = ease(this.flip, this.flipTarget, 7);
    const tx = (this.tilt.x * Math.PI) / 180;
    const ty = (this.tilt.y * Math.PI) / 180;
    this.printGroup.rotation.set(tx, 0, ty + this.flip * Math.PI);
    const reach = Math.max(Math.abs(Math.sin(tx)) * this.printH, Math.abs(Math.sin(ty)) * this.printW) / 2;
    this.bump = ease(this.bump, 0, 9);
    const hop = Math.sin(Math.min(1, this.bump) * Math.PI) * 0.05;
    this.printGroup.position.y = 0.004 + reach + hop + Math.sin(this.flip * Math.PI) * this.printW * 0.5;

    // fragments lift, shadows follow on the mat
    for (const f of this.frags) {
      f.lift = ease(f.lift, f.liftTarget, 12);
      f.group.position.y = f.lift;
      const tiltLift = this.printGroup.position.y;
      const off = (f.lift + tiltLift) * 0.55;
      f.shadow.position.set(f.group.position.x + off + 0.012, 0.001, f.group.position.z + off * 0.7 + 0.012);
      f.shadow.rotation.y = f.group.rotation.y;
      f.shadow.visible = this.flip < 0.05;
      const sc = 1 + (f.lift + tiltLift) * 0.12;
      f.shadow.scale.setScalar(sc);
      // dust shadows slide further when the light rakes across
      const rake = 1 + Math.abs(this.tilt.y) * 0.18 + Math.abs(this.tilt.x) * 0.18;
      f.dustShadow.position.set(0.004 * (rake - 1) * Math.sign(this.tilt.y || 1), 0, 0.003 * (rake - 1));
      (f.dustShadow.material as THREE.MeshBasicMaterial).opacity = Math.min(0.7, 0.35 + (rake - 1) * 0.06);
    }

    // held tool: follows tightly, leans into the motion, dips when pressed
    if (this.rig.visible) {
      this.rigPress = ease(this.rigPress, this.rigPressTarget, 20);
      const hover = (1 - this.rigPress) * (this.held === 'loupe' ? 0.02 : 0.085);
      const target = this.rigTarget.clone().add(new THREE.Vector3(0, hover, 0));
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
      if (this.held && this.held !== 'loupe') {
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
