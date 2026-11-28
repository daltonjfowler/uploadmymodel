// The 3D plate: the Workhorse bed, the models on it, the camera, and mouse handling.
//
// World axes match the printer: X to the right, Y to the back, Z up. The bed is drawn centred on
// 0,0 (like Cura); exportPlateSTL() shifts to printer coordinates (front-left corner is 0,0).
//
// Each model keeps its turns and mirrors baked into its own geometry (so the size shown in mm is
// always the true size along the printer's axes), sits with its lowest point on the bed, and keeps
// its scale on the mesh. Only X/Y position is free: a model can never float or sink.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { LINE_TYPES } from './gcode.js';
import { cutByPlanes, PLANE_DIRS, planeCovers, planeFrame } from './plane-cut.js';
import { LIMITS } from '../../shared/settings.js';

// Picking a 500k-triangle model by testing every triangle takes ~0.25 s on a slow Chromebook, too
// slow for hover and drag. three-mesh-bvh (MIT) builds a search tree per model instead. Building
// one takes a moment, so it is built when the browser is idle after the shape changes
// (scheduleTrees), and only for models up to TREE_MAX_TRIANGLES; without one, hover uses the
// model's box and a click does a plain (slower) raycast. The library's worker builder is not used: it borrows the position array
// while building, and this app reads that array (paint, turns) at any time.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const MODEL_COLOR = new THREE.Color('#fb923c');
const OVERHANG_COLOR = new THREE.Color('#e5484d');
const OUTSIDE_TINT = new THREE.Color('#7d848f');
// Faces touching the bed never need support, even when they face down.
const ON_BED_MM = 0.3;
// Red faces the support check looks under (a sample, by area, on big models).
const SUPPORT_SAMPLES = 1500;
// Points spread over a triangle (barycentric weights), the centre first; a big red face uses the
// first n of them.
const SPREAD = [[1 / 3, 1 / 3, 1 / 3]];
for (let i = 1; i < 6; i++) {
  for (let j = 1; i + j < 6; j++) SPREAD.push([i / 6, j / 6, (6 - i - j) / 6]);
}

const THEMES = {
  light: { bg: '#e8ecf1', plate: '#cfd5dc', margin: '#bcc3cc', minor: '#b8bfc8', major: '#98a1ac', volume: '#8d97a3', text: '#6b7480' },
  dark: { bg: '#0d1117', plate: '#232932', margin: '#1b2027', minor: '#2d343e', major: '#414a56', volume: '#56606d', text: '#7d8792' },
};

const VIEWS = {
  home: { pos: [0, -430, 300], target: [0, 15, 30] },
  front: { pos: [0, -620, 120], target: [0, 0, 80] },
  top: { pos: [0, -0.01, 700], target: [0, 0, 0] },
  left: { pos: [-620, 0, 120], target: [0, 0, 80] },
  right: { pos: [620, 0, 120], target: [0, 0, 80] },
  // From under the bed. The plate is only drawn from above, so it turns see-through and the red
  // undersides that need support show up.
  below: { pos: [0, -330, -230], target: [0, 0, 20] },
};

let nextId = 1;

export class Model {
  constructor(name, positions) {
    this.id = nextId++;
    this.name = name;
    this.original = positions.slice();
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length), 3));
    // flatShading: the GPU works out each face's normal, so no normals array is stored or rebuilt.
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.04, flatShading: true });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.userData.model = this;
    this.baseSize = new THREE.Vector3(); // size before scale, mm
    this.overhangArea = 0; // mm², faces that will need support
    this.outside = false;
    normalize(this);
  }

  get triangles() {
    return this.geometry.attributes.position.count / 3;
  }

  /** True size in mm along X, Y, Z. */
  get size() {
    return this.baseSize.clone().multiply(this.mesh.scale);
  }

  get position() {
    return this.mesh.position;
  }

  /** Volume in mm³ (signed tetrahedra; correct for closed meshes). */
  get volume() {
    const p = this.geometry.attributes.position.array;
    let v = 0;
    for (let i = 0; i < p.length; i += 9) {
      v += p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7])
        - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6])
        + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6]);
    }
    const s = this.mesh.scale;
    return Math.abs(v / 6) * s.x * s.y * s.z;
  }
}

// Centre X/Y on 0, put the lowest point at Z = 0, and reset the bounds. Plain loops over the
// typed array: three's helpers make a Vector3 per corner, which is slow on big models.
function normalize(model) {
  const g = model.geometry;
  const p = g.attributes.position.array;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (let i = 0; i < p.length; i += 3) {
    p[i] -= cx;
    p[i + 1] -= cy;
    p[i + 2] -= z0;
  }
  const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
  model.baseSize.set(sx, sy, sz);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-sx / 2, -sy / 2, 0), new THREE.Vector3(sx / 2, sy / 2, sz));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, sz / 2), Math.hypot(sx, sy, sz) / 2);
  g.attributes.position.needsUpdate = true;
  if (g.boundsTree) g.disposeBoundsTree(); // the shape moved; rebuilt on the next pick
}

// Apply a matrix to the model's own geometry. A mirror turns triangles inside out, so swap two
// corners of each one to keep the outside facing out.
function bake(model, matrix) {
  const p = model.geometry.attributes.position.array;
  const e = matrix.elements;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    p[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    p[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    p[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  if (matrix.determinant() < 0) {
    for (let i = 0; i < p.length; i += 9) {
      for (let k = 0; k < 3; k++) {
        const t = p[i + 3 + k];
        p[i + 3 + k] = p[i + 6 + k];
        p[i + 6 + k] = t;
      }
    }
  }
  normalize(model);
}

const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 200));
// Above this, building the tree freezes a slow Chromebook for over a second, which costs more than
// it saves: such models use box hover and a plain raycast on click (~0.1-0.4 s) instead.
const TREE_MAX_TRIANGLES = 200_000;
const wantsTree = (m) => !m.geometry.boundsTree && m.triangles <= TREE_MAX_TRIANGLES;

export class Viewer extends EventTarget {
  constructor(host, printer) {
    super();
    this.host = host;
    this.printer = printer;
    this.models = [];
    this.selected = null; // the model the tool panel shows (the last one clicked)
    this.selection = new Set(); // every selected model; Ctrl + click adds more
    this.gizmo = null; // 'rotate' shows the rotate rings
    this.stage = 'prepare';
    this.previewParts = [];
    this.undoStack = [];
    this.redoStack = [];
    this.pending = null;
    this.layFlatPicking = false;
    this.overhangCos = Math.cos(THREE.MathUtils.degToRad(90 - printer.supportAngleDeg));
    this.themeName = 'light';

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;
    this.canvas.setAttribute('aria-label', '3D view of the printer bed');

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    this.camera.up.set(0, 0, 1);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(-200, -300, 500);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 0.55);
    rim.position.set(300, 400, 200);
    this.scene.add(rim);

    this.buildBed();

    this.selectionBoxes = [];
    this.buildRings();

    // "45°" next to the cursor while a rotate ring is dragged.
    this.angleLabel = document.createElement('div');
    this.angleLabel.className = 'angle-label';
    this.angleLabel.hidden = true;
    host.appendChild(this.angleLabel);

    // Our pointer handler goes on before OrbitControls', so grabbing a model can stop the camera
    // from turning at the same time.
    this.raycaster = new THREE.Raycaster();
    this.drag = null;
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('contextmenu', (e) => this.onContextMenu(e));

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 60;
    this.controls.maxDistance = 1800;
    this.controls.maxPolarAngle = Math.PI * 0.8; // may dip under the see-through bed to check undersides
    this.controls.addEventListener('change', () => this.requestRender());

    this.setView('home', false);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  // ---- Rotate rings (Cura's rotate tool) ------------------------------------------------------
  // Three rings round the selected model: red turns about X, green about Y, blue about Z. Each has a
  // thin visible ring and a fat invisible one that is easy to grab. Turns snap to 15°, like Cura.

  buildRings() {
    this.rings = new THREE.Group();
    this.rings.visible = false;
    this.ringParts = {};
    const make = (axis, color) => {
      const group = new THREE.Group();
      const vis = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.024, 8, 128),
        new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }),
      );
      vis.renderOrder = 10;
      const hit = new THREE.Mesh(new THREE.TorusGeometry(1, 0.075, 6, 64), new THREE.MeshBasicMaterial({ visible: false }));
      hit.userData.axis = axis;
      group.add(vis, hit);
      if (axis === 'x') group.rotation.y = Math.PI / 2;
      else if (axis === 'y') group.rotation.x = Math.PI / 2;
      this.rings.add(group);
      this.ringParts[axis] = { vis, hit, color };
    };
    make('x', 0xe5484d);
    make('y', 0x30a46c);
    make('z', 0x3e63dd);
    this.scene.add(this.rings);
  }

  setGizmo(name) {
    this.gizmo = name;
    this.updateRings();
    this.requestRender();
  }

  updateRings() {
    const m = this.selection.size === 1 ? this.selected : null;
    const show = this.gizmo === 'rotate' && !!m && !this.ringDrag && this.stage !== 'preview';
    this.rings.visible = show || !!this.ringDrag;
    if (!m || this.ringDrag) return;
    const s = m.size;
    this.rings.position.set(m.position.x, m.position.y, s.z / 2);
    this.rings.scale.setScalar(Math.max(s.x, s.y, s.z) * 0.62 + 6);
  }

  hitRing(e) {
    if (!this.rings.visible) return null;
    this.setRay(e);
    const hits = this.raycaster.intersectObjects(Object.values(this.ringParts).map((p) => p.hit), false);
    return hits[0]?.object.userData.axis ?? null;
  }

  // Angle of the pointer round the ring's axis, in the ring's plane (radians, right-handed).
  ringAngle(e) {
    const d = this.ringDrag;
    this.setRay(e);
    const p = this.raycaster.ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!p) return null;
    const v = p.sub(d.center);
    return Math.atan2(v.dot(d.w), v.dot(d.u));
  }

  startRingDrag(e, axis) {
    const m = this.selected;
    const n = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    const basis = { x: [[0, 1, 0], [0, 0, 1]], y: [[0, 0, 1], [1, 0, 0]], z: [[1, 0, 0], [0, 1, 0]] }[axis];
    const center = this.rings.position.clone();
    this.ringDrag = {
      model: m,
      axis,
      n,
      center,
      u: new THREE.Vector3(...basis[0]),
      w: new THREE.Vector3(...basis[1]),
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, center),
      startPos: m.position.clone(),
      total: 0,
      snapped: 0,
    };
    const a = this.ringAngle(e);
    if (a === null) {
      this.ringDrag = null;
      return false;
    }
    this.ringDrag.last = a;
    for (const [k, part] of Object.entries(this.ringParts)) part.vis.material.opacity = k === axis ? 1 : 0.25;
    return true;
  }

  moveRingDrag(e) {
    const d = this.ringDrag;
    const a = this.ringAngle(e);
    if (a === null) return;
    let delta = a - d.last;
    if (delta > Math.PI) delta -= 2 * Math.PI;
    if (delta < -Math.PI) delta += 2 * Math.PI;
    d.last = a;
    d.total += delta;
    const deg = Math.round(THREE.MathUtils.radToDeg(d.total) / 15) * 15;
    if (deg !== d.snapped) {
      d.snapped = deg;
      // Preview: turn about the model's middle, then scale, in that order, because that is what
      // baking does (turns go into the shape, scale stays along the printer's axes). three's own
      // position/rotation/scale would scale first, which looks wrong on a stretched model.
      const m = d.model;
      const c = new THREE.Vector3(0, 0, m.baseSize.z / 2);
      const turn = new THREE.Matrix4().makeRotationAxis(d.n, THREE.MathUtils.degToRad(deg));
      m.mesh.matrixAutoUpdate = false;
      m.mesh.matrix.makeTranslation(d.startPos.x, d.startPos.y, 0)
        .multiply(new THREE.Matrix4().makeScale(m.mesh.scale.x, m.mesh.scale.y, m.mesh.scale.z))
        .multiply(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z))
        .multiply(turn)
        .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
      m.mesh.matrixWorldNeedsUpdate = true;
      this.requestRender();
    }
    const rect = this.canvas.getBoundingClientRect();
    this.angleLabel.textContent = `${deg}°`;
    this.angleLabel.style.left = `${e.clientX - rect.left + 16}px`;
    this.angleLabel.style.top = `${e.clientY - rect.top - 10}px`;
    this.angleLabel.hidden = false;
  }

  endRingDrag() {
    const d = this.ringDrag;
    this.ringDrag = null;
    this.angleLabel.hidden = true;
    for (const part of Object.values(this.ringParts)) part.vis.material.opacity = 0.95;
    d.model.mesh.matrixAutoUpdate = true;
    d.model.mesh.position.copy(d.startPos);
    d.model.mesh.updateMatrix();
    if (d.snapped % 360 !== 0) this.rotate(d.model, d.axis, d.snapped);
    else this.changed();
  }

  // ---- Scene: bed, grid, build volume -------------------------------------------------------

  buildBed() {
    const { x: W, y: D, z: H } = this.printer.bed;
    const m = this.printer.edgeMarginMm;
    this.bedGroup = new THREE.Group();

    // The plate, with a darker band where models may not go.
    const outer = new THREE.Shape();
    outer.moveTo(-W / 2, -D / 2); outer.lineTo(W / 2, -D / 2); outer.lineTo(W / 2, D / 2); outer.lineTo(-W / 2, D / 2);
    const inner = new THREE.Path();
    inner.moveTo(-W / 2 + m, -D / 2 + m); inner.lineTo(-W / 2 + m, D / 2 - m); inner.lineTo(W / 2 - m, D / 2 - m); inner.lineTo(W / 2 - m, -D / 2 + m);
    outer.holes.push(inner);
    this.marginMat = new THREE.MeshBasicMaterial();
    const band = new THREE.Mesh(new THREE.ShapeGeometry(outer), this.marginMat);
    band.position.z = -0.05;
    this.plateMat = new THREE.MeshBasicMaterial();
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(W - 2 * m, D - 2 * m), this.plateMat);
    plate.position.z = -0.06;
    this.bedGroup.add(band, plate);

    // Grid: 10 mm lines, heavier every 50 mm, from the centre out (like Cura).
    const minor = [];
    const major = [];
    for (let v = 0; v <= W / 2; v += 10) {
      for (const s of v === 0 ? [1] : [1, -1]) {
        const list = v % 50 === 0 ? major : minor;
        list.push(s * v, -D / 2, 0, s * v, D / 2, 0);
      }
    }
    for (let v = 0; v <= D / 2; v += 10) {
      for (const s of v === 0 ? [1] : [1, -1]) {
        const list = v % 50 === 0 ? major : minor;
        list.push(-W / 2, s * v, 0, W / 2, s * v, 0);
      }
    }
    const lines = (arr, mat) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      return new THREE.LineSegments(g, mat);
    };
    this.minorMat = new THREE.LineBasicMaterial();
    this.majorMat = new THREE.LineBasicMaterial();
    this.bedGroup.add(lines(minor, this.minorMat), lines(major, this.majorMat));

    // Build volume outline.
    this.volumeMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.8 });
    const box = new THREE.EdgesGeometry(new THREE.BoxGeometry(W, D, H));
    const volume = new THREE.LineSegments(box, this.volumeMat);
    volume.position.z = H / 2;
    this.bedGroup.add(volume);

    // Printer axes at the front-left corner, which is 0,0 on the real printer.
    const axis = (to, color) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(...to)]);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
      l.position.set(-W / 2, -D / 2, 0.1);
      return l;
    };
    this.bedGroup.add(axis([24, 0, 0], 0xe5484d), axis([0, 24, 0], 0x30a46c), axis([0, 0, 24], 0x3e63dd));

    // "FRONT" painted on the floor in front of the bed, so students know which way is which.
    this.frontCanvas = document.createElement('canvas');
    this.frontCanvas.width = 512;
    this.frontCanvas.height = 64;
    this.frontTexture = new THREE.CanvasTexture(this.frontCanvas);
    this.frontTexture.anisotropy = 4;
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 15),
      new THREE.MeshBasicMaterial({ map: this.frontTexture, transparent: true, depthWrite: false }),
    );
    label.position.set(0, -D / 2 - 12, 0);
    this.bedGroup.add(label);

    this.scene.add(this.bedGroup);
  }

  /**
   * Switch to another printer (shared/settings.js PRINTERS): a new bed and build volume. Models keep
   * their place (the bed is centred on 0,0 for every printer); one that no longer fits turns red like
   * any model off the bed. Not an Undo step: the printer is a setting, not a plate change.
   */
  setPrinter(printer) {
    if (!printer || printer === this.printer) return;
    this.printer = printer;
    this.scene.remove(this.bedGroup);
    this.bedGroup.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose?.(); // buildBed() makes all of them new
    });
    this.frontTexture?.dispose();
    this.buildBed();
    this.setTheme(this.themeName);
    this.changed();
  }

  setTheme(name) {
    this.themeName = name === 'dark' ? 'dark' : 'light';
    const t = THEMES[this.themeName];
    this.scene.background = new THREE.Color(t.bg);
    this.plateMat.color.set(t.plate);
    this.marginMat.color.set(t.margin);
    this.minorMat.color.set(t.minor);
    this.majorMat.color.set(t.major);
    this.volumeMat.color.set(t.volume);
    const ctx = this.frontCanvas.getContext('2d');
    ctx.clearRect(0, 0, 512, 64);
    ctx.fillStyle = t.text;
    ctx.font = '600 40px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FRONT', 256, 34);
    this.frontTexture.needsUpdate = true;
    this.requestRender();
  }

  // ---- Rendering ----------------------------------------------------------------------------

  resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  // Draw only when something changed: kind to slow Chromebooks and their batteries.
  requestRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.renderer.render(this.scene, this.camera);
    });
  }

  setView(name, animate = true) {
    const v = VIEWS[name] ?? VIEWS.home;
    const endPos = new THREE.Vector3(...v.pos);
    const endTarget = new THREE.Vector3(...v.target);
    if (!animate) {
      this.camera.position.copy(endPos);
      this.controls?.target.copy(endTarget);
      this.controls?.update();
      this.requestRender();
      return;
    }
    const startPos = this.camera.position.clone();
    const startTarget = this.controls.target.clone();
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 380);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      this.camera.position.lerpVectors(startPos, endPos, e);
      this.controls.target.lerpVectors(startTarget, endTarget, e);
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---- Models -------------------------------------------------------------------------------

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  changed() {
    for (const m of this.models) this.checkFit(m);
    this.updateSelectionBox();
    this.updateRings();
    this.scheduleTrees();
    this.scheduleSupportCheck();
    this.requestRender();
    this.emit('change');
  }

  // Build missing search trees one model at a time, in idle moments.
  scheduleTrees() {
    if (this.treeQueued) return;
    this.treeQueued = true;
    idle(() => {
      this.treeQueued = false;
      const m = this.models.find(wantsTree);
      if (!m || this.drag || this.ringDrag) {
        if (m) this.scheduleTrees();
        return;
      }
      m.geometry.computeBoundsTree();
      if (!this.models.some(wantsTree)) this.scheduleSupportCheck(); // all trees ready: check now
      this.scheduleTrees();
    }, { timeout: 2000 });
  }

  // ---- Undo / redo ----------------------------------------------------------------------------
  // Every change to the plate records how to undo and redo itself. Turns are undone with the
  // inverse turn (the shape comes back exactly; only its centring is redone), so big models do not
  // need a copy per step. Removed models stay alive in the history so Undo can bring them back.

  record(entry) {
    if (this.pending) {
      this.pending.push(entry);
      return;
    }
    this.undoStack.push(entry);
    const dropped = this.redoStack;
    if (this.undoStack.length > 60) dropped.push(this.undoStack.shift());
    this.redoStack = [];
    this.release(dropped);
    this.emit('history');
  }

  // History entries that add or remove models list them in `models`. When entries are dropped
  // (redo cleared by a new change, or the oldest undo trimmed), a model that is off the plate and
  // named by no remaining entry can never come back: free its GPU buffers.
  release(entries) {
    const gone = new Set(entries.flatMap((e) => e.models ?? []));
    if (!gone.size) return;
    for (const e of [...this.undoStack, ...this.redoStack]) for (const m of e.models ?? []) gone.delete(m);
    for (const m of gone) {
      if (this.models.includes(m)) continue;
      m.geometry.disposeBoundsTree?.();
      m.geometry.dispose();
      m.material.dispose();
    }
  }

  /** Run fn so that everything it changes is one Undo step. */
  transaction(label, fn) {
    if (this.pending) return fn();
    this.pending = [];
    try {
      return fn();
    } finally {
      const list = this.pending;
      this.pending = null;
      if (list.length === 1) this.record(list[0]);
      else if (list.length) {
        this.record({
          label,
          undo: () => [...list].reverse().forEach((e) => e.undo()),
          redo: () => list.forEach((e) => e.redo()),
          models: list.flatMap((e) => e.models ?? []),
        });
      }
    }
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return null;
    e.undo();
    this.redoStack.push(e);
    this.changed();
    this.emit('history');
    return e.label;
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return null;
    e.redo();
    this.undoStack.push(e);
    this.changed();
    this.emit('history');
    return e.label;
  }

  attach(model, index = this.models.length) {
    model.mesh.visible = this.stage !== 'preview';
    this.models.splice(index, 0, model);
    this.scene.add(model.mesh);
    this.select(model);
  }

  detach(model) {
    const index = this.models.indexOf(model);
    if (index < 0) return -1;
    this.scene.remove(model.mesh);
    this.models.splice(index, 1);
    if (this.selection.has(model)) {
      this.selection.delete(model);
      this.selectMany([...this.selection], [...this.selection].pop() ?? null);
    }
    return index;
  }

  addModel(name, positions) {
    const model = new Model(name, positions);
    this.paint(model);
    this.placeFree(model);
    this.attach(model);
    this.record({ label: `add ${name}`, undo: () => this.detach(model), redo: () => this.attach(model), models: [model] });
    this.changed();
    return model;
  }

  remove(model) {
    if (!model) return;
    const index = this.detach(model);
    if (index < 0) return;
    this.record({ label: `delete ${model.name}`, undo: () => this.attach(model, index), redo: () => this.detach(model), models: [model] });
    this.changed();
  }

  clear() {
    this.transaction('clear the plate', () => {
      for (const m of [...this.models]) this.remove(m);
    });
  }

  duplicate(model) {
    if (!model) return null;
    const copy = new Model(model.name, model.geometry.attributes.position.array.slice());
    copy.original = model.original.slice();
    copy.health = model.health;
    copy.fileBase = model.fileBase;
    copy.mesh.scale.copy(model.mesh.scale);
    copy.position.copy(model.position);
    this.paint(copy);
    copy.fitted = this.placeFree(copy);
    this.attach(copy);
    this.record({ label: `copy ${model.name}`, undo: () => this.detach(copy), redo: () => this.attach(copy), models: [copy] });
    this.changed();
    return copy;
  }

  /**
   * Swap a model for its parts (from splitParts in split.js). Each part keeps its place on the
   * plate and the model's scale; a part that lands on another (it was stacked on top of it) moves
   * to a free spot. One Undo step puts the model back.
   */
  splitModel(model, parts) {
    const index = this.models.indexOf(model);
    if (index < 0 || parts.length < 2) return [];
    // Never past the slicer's limit (the Worker would refuse the plate at Slice): nothing changes.
    if (this.trianglesAfterSplit(model, parts) > LIMITS.maxTriangles) return [];
    const s = model.mesh.scale;
    const made = parts.map((p, i) => {
      const m = new Model(`${model.name} ${i + 1}`, p.positions);
      m.fileBase = model.fileBase ?? model.name; // the G-code is still named after the file
      m.mesh.scale.copy(s);
      m.position.set(model.position.x + p.cx * s.x, model.position.y + p.cy * s.y, 0);
      this.paint(m);
      return m;
    });
    const footprint = (m) => {
      const z = m.size;
      return [m.position.x - z.x / 2, m.position.y - z.y / 2, m.position.x + z.x / 2, m.position.y + z.y / 2];
    };
    const onTop = made.filter((m, i) => made.slice(0, i).some((o) => {
      const [a0, a1, a2, a3] = footprint(m), [b0, b1, b2, b3] = footprint(o);
      return a0 < b2 && b0 < a2 && a1 < b3 && b1 < a3;
    }));
    this.detach(model);
    made.forEach((m, i) => this.attach(m, index + i));
    for (const m of onTop) this.placeFree(m);
    const places = made.map((m) => m.position.clone());
    this.record({
      label: `split ${model.name}`,
      undo: () => {
        made.forEach((m) => this.detach(m));
        this.attach(model, index);
      },
      redo: () => {
        this.detach(model);
        made.forEach((m, i) => {
          m.position.copy(places[i]);
          this.attach(m, index + i);
        });
      },
      models: [model, ...made],
    });
    this.selectMany(made, made.at(-1));
    this.changed();
    return made;
  }

  /** Triangles on the whole plate if `model` were swapped for `parts` ({ positions } each). */
  trianglesAfterSplit(model, parts) {
    const plate = this.models.reduce((n, m) => n + m.triangles, 0);
    return plate - model.triangles + parts.reduce((n, p) => n + p.positions.length / 9, 0);
  }

  // ---- Split by plane (plane-cut.js) ----------------------------------------------------------
  // Planes are { axis: 'x' | 'y' | 'z', at } in bed millimetres (Z = height above the bed), and may be
  // tilted, slid and made smaller (tiltU, tiltV, du, dv, w, h: see planeFrame).

  /** The model's box on the bed, mm: [x0, y0, z0, x1, y1, z1]. */
  worldBox(model) {
    model.mesh.updateMatrixWorld();
    const b = model.geometry.boundingBox.clone().applyMatrix4(model.mesh.matrixWorld);
    return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z];
  }

  /**
   * Show see-through cut planes over `model` (null hides them). Colours match the rotate rings. The
   * `active` plane (the last one by default) gets two rings to drag, which tilt it.
   */
  setCutPlanes(model, planes = [], active = planes.length - 1) {
    this.cutState = model && planes.length ? { model, planes, active: Math.min(active, planes.length - 1) } : null;
    if (!this.cutGroup) {
      this.cutGroup = new THREE.Group();
      this.scene.add(this.cutGroup);
    }
    for (const c of [...this.cutGroup.children]) {
      this.cutGroup.remove(c);
      c.traverse((o) => {
        o.geometry?.dispose();
        o.material?.dispose();
      });
    }
    if (model && planes.length) {
      const box = this.worldBox(model);
      const color = { x: 0xe5484d, y: 0x30a46c, z: 0x3e63dd };
      for (const p of planes) {
        const f = planeFrame(p, box);
        const geo = new THREE.PlaneGeometry(f.draw.w, f.draw.h);
        const mesh = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({ color: color[p.axis], transparent: true, opacity: f.half ? 0.38 : 0.28, side: THREE.DoubleSide, depthWrite: false }),
        );
        // the plane's own directions become its local X and Y (Z = u x v, so it is a turn, never a mirror)
        const u = new THREE.Vector3(...f.u), v = new THREE.Vector3(...f.v);
        mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, u.clone().cross(v)));
        mesh.position.set(...f.draw.c);
        // a smaller plane gets a solid edge, so its size is easy to see
        if (f.half) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: color[p.axis] })));
        mesh.renderOrder = 10;
        mesh.raycast = () => {}; // never picked: clicks go to the model behind it
        this.cutGroup.add(mesh);
      }
    }
    this.updatePlaneRings();
    this.requestRender();
  }

  // ---- Rings on the cut plane (Dalton, 2026-10-28: "make rotating the plane intuitive") ------------
  // Two rings round the active plane's middle, one per tilt: drag one and the plane leans round that
  // ring's axis, in 5° steps, the angle shown by the pointer. Same feel as the model's rotate rings.

  updatePlaneRings() {
    if (!this.planeRings) {
      this.planeRings = new THREE.Group();
      this.planeRingParts = {};
      for (const which of ['tiltU', 'tiltV']) {
        const group = new THREE.Group();
        const vis = new THREE.Mesh(
          new THREE.TorusGeometry(1, 0.03, 8, 128),
          new THREE.MeshBasicMaterial({ depthTest: false, transparent: true, opacity: 0.95 }),
        );
        vis.renderOrder = 12;
        const hit = new THREE.Mesh(new THREE.TorusGeometry(1, 0.09, 6, 64), new THREE.MeshBasicMaterial({ visible: false }));
        hit.userData.which = which;
        group.add(vis, hit);
        this.planeRings.add(group);
        this.planeRingParts[which] = { group, vis, hit };
      }
      this.scene.add(this.planeRings);
    }
    const st = this.cutState;
    this.planeRings.visible = !!st && this.stage !== 'preview';
    if (!st || this.planeDrag) return;
    const pl = st.planes[st.active];
    const box = this.worldBox(st.model);
    const f = planeFrame(pl, box);
    const flat = planeFrame({ axis: pl.axis, at: pl.at }, box); // the fixed lines the tilts turn round
    const color = { x: 0xe5484d, y: 0x30a46c, z: 0x3e63dd };
    const names = PLANE_DIRS[pl.axis];
    const r = Math.max(12, Math.min(f.draw.w, f.draw.h) * 0.42);
    this.planeRings.position.set(...f.c);
    for (const [i, which] of ['tiltU', 'tiltV'].entries()) {
      const part = this.planeRingParts[which];
      const axis = new THREE.Vector3(...(i ? flat.v : flat.u));
      part.axis = axis;
      part.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis); // a ring lies round its axis
      part.group.scale.setScalar(r * (i ? 0.86 : 1)); // two sizes, so they never sit on each other
      part.vis.material.color.setHex(color[names[i]]);
    }
  }

  hitPlaneRing(e) {
    if (!this.planeRings?.visible) return null;
    this.setRay(e);
    const hits = this.raycaster.intersectObjects(Object.values(this.planeRingParts).map((p) => p.hit), false);
    return hits[0]?.object.userData.which ?? null;
  }

  planeRingAngle(e) {
    const d = this.planeDrag;
    this.setRay(e);
    const p = this.raycaster.ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!p) return null;
    const v = p.sub(d.center);
    return Math.atan2(v.dot(d.w), v.dot(d.u));
  }

  startPlaneRingDrag(e, which) {
    const st = this.cutState;
    const n = this.planeRingParts[which].axis.clone();
    const u = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1).cross(n).normalize() : new THREE.Vector3(1, 0, 0);
    const w = n.clone().cross(u); // u, w, n right-handed: the angle grows the way the tilt does
    const center = this.planeRings.position.clone();
    const pl = st.planes[st.active];
    this.planeDrag = { which, pl, n, u, w, center, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, center), start: pl[which] ?? 0, total: 0 };
    // A ring seen edge-on (the camera looks along its face) is a line on screen: going round it means
    // nothing, so then dragging up or down tilts it instead.
    const look = center.clone().sub(this.camera.position).normalize();
    if (Math.abs(look.dot(n)) < 0.3) {
      this.planeDrag.screenY = e.clientY;
      return true;
    }
    const a = this.planeRingAngle(e);
    if (a === null) {
      this.planeDrag = null;
      return false;
    }
    this.planeDrag.last = a;
    for (const [k, part] of Object.entries(this.planeRingParts)) part.vis.material.opacity = k === which ? 1 : 0.25;
    return true;
  }

  movePlaneRingDrag(e) {
    const d = this.planeDrag;
    if (d.screenY !== undefined) d.total = THREE.MathUtils.degToRad((d.screenY - e.clientY) / 2); // ½° a pixel, up = +
    else {
      const a = this.planeRingAngle(e);
      if (a === null) return;
      let delta = a - d.last;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      d.last = a;
      d.total += delta;
    }
    const deg = Math.max(-80, Math.min(80, Math.round((d.start + THREE.MathUtils.radToDeg(d.total)) / 5) * 5));
    if (deg !== d.pl[d.which]) {
      d.pl[d.which] = deg;
      const st = this.cutState;
      this.setCutPlanes(st.model, st.planes, st.active);
    }
    const rect = this.canvas.getBoundingClientRect();
    this.angleLabel.textContent = `${deg}°`;
    this.angleLabel.style.left = `${e.clientX - rect.left + 16}px`;
    this.angleLabel.style.top = `${e.clientY - rect.top - 10}px`;
    this.angleLabel.hidden = false;
  }

  endPlaneRingDrag() {
    this.planeDrag = null;
    this.angleLabel.hidden = true;
    for (const part of Object.values(this.planeRingParts)) part.vis.material.opacity = 0.95;
    this.updatePlaneRings();
    this.requestRender();
    this.emit('cutplanes'); // the panel shows the new tilt
  }

  /**
   * Cut `model` along the planes. Each piece is closed (its cut face filled) and becomes its own model;
   * pieces move a few mm apart along each cut, and a piece cut off the top drops onto the bed. One Undo
   * step. Returns { made, open, missed } (open: some of the cut could not be closed: the model has holes;
   * missed: cut faces a smaller plane did not cover whole, left joined).
   */
  cutModel(model, planes) {
    const s = model.mesh.scale, at = model.position;
    const box = this.worldBox(model);
    const toBed = model.mesh.matrixWorld;
    const toModel = toBed.clone().invert();
    const frames = planes.map((p) => planeFrame(p, box));
    // bed mm -> the model's own coordinates (turns are baked into the corners, so only scale and move)
    const local = planes.map((p, i) => {
      const f = frames[i];
      const keep = f.half && ((pts) => planeCovers(f, pts.map((q) => new THREE.Vector3(...q).applyMatrix4(toBed).toArray())));
      if (!f.tilted) {
        return {
          axis: p.axis,
          at: p.axis === 'z' ? p.at / s.z : (p.at - at[p.axis]) / s[p.axis],
          keep: keep || null,
        };
      }
      const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...f.n), new THREE.Vector3(...f.c)).applyMatrix4(toModel);
      return { normal: pl.normal.toArray(), at: -pl.constant, keep: keep || null };
    });
    const { pieces, open, missed, mended } = cutByPlanes(model.geometry.attributes.position.array, local);
    if (pieces.length < 2) return { made: [], open, missed };
    const GAP = 4; // mm between pieces, per cut
    const parts = pieces.map((pc) => {
      const p = pc.positions;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        if (p[i] < x0) x0 = p[i];
        if (p[i] > x1) x1 = p[i];
        if (p[i + 1] < y0) y0 = p[i + 1];
        if (p[i + 1] > y1) y1 = p[i + 1];
      }
      let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      // apart along each cut's direction on the bed (a flat or nearly flat cut: the top just drops)
      frames.forEach((f, k) => {
        const flat = Math.hypot(f.n[0], f.n[1]);
        if (flat < 0.3) return;
        cx += (pc.side[k] * GAP * f.n[0]) / flat / 2 / s.x;
        cy += (pc.side[k] * GAP * f.n[1]) / flat / 2 / s.y;
      });
      return { positions: p, cx, cy };
    });
    // Filled cut faces add triangles: over the slicer's limit, cut nothing and say how many.
    const triangles = this.trianglesAfterSplit(model, parts);
    if (triangles > LIMITS.maxTriangles) return { made: [], open, missed, triangles };
    return { made: this.splitModel(model, parts), open, missed, mended };
  }

  // ---- Servo pockets and mounts (csg-tools.js, main.js) ---------------------------------------
  // CSG works in "model mm": the model's own corners times its scale, origin at model.position. Turns
  // are baked into the corners and the model sits at z = 0, so model mm are bed mm minus the position.

  /** The model's corners in model mm (a copy). */
  modelMm(model) {
    const p = model.geometry.attributes.position.array, s = model.mesh.scale;
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      out[i] = p[i] * s.x;
      out[i + 1] = p[i + 1] * s.y;
      out[i + 2] = p[i + 2] * s.z;
    }
    return out;
  }

  /** Bed mm -> model mm. */
  toModelMm(model, point) {
    return point.clone().sub(new THREE.Vector3(model.position.x, model.position.y, 0));
  }

  /**
   * The model's surface where a ray from `origin` (bed mm) along `dir` first meets it, from either side:
   * { point, normal (out of the model, bed frame), distance } or null.
   */
  surfaceAt(model, origin, dir) {
    model.mesh.updateMatrixWorld();
    const ray = new THREE.Raycaster(origin, dir.clone().normalize());
    ray.firstHitOnly = true;
    const side = model.material.side;
    model.material.side = THREE.DoubleSide; // from inside the model its walls face away
    const hit = ray.intersectObject(model.mesh, false)[0];
    model.material.side = side;
    if (!hit) return null;
    return { point: hit.point, normal: this.worldNormal(model, hit.face.normal), distance: hit.distance };
  }

  /** A face normal from the model's own corners to the bed frame (scale squashes normals the other way). */
  worldNormal(model, n) {
    return n.clone().divide(model.mesh.scale).normalize();
  }

  /** How far the model goes in from `point` along -`normal` before coming out again (mm; Infinity: never). */
  depthAt(model, point, normal) {
    const n = normal.clone().normalize();
    const hit = this.surfaceAt(model, point.clone().addScaledVector(n, -0.05), n.clone().negate());
    return hit ? hit.distance + 0.05 : Infinity;
  }

  /** See-through solids over `model` (model mm triangle soups; null hides them). */
  setGhost(model, soups = [], handle = null) {
    this.setServoHandle(model && soups.length ? { model, ...handle } : null);
    if (this.ghost) {
      this.scene.remove(this.ghost);
      this.ghost.geometry.dispose();
      this.ghost.material.dispose();
      this.ghost = null;
    }
    if (model && soups.length) {
      const all = new Float32Array(soups.reduce((n, s) => n + s.length, 0));
      let o = 0;
      for (const s of soups) {
        all.set(s, o);
        o += s.length;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(all, 3));
      this.ghost = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x3e63dd, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
      this.ghost.position.set(model.position.x, model.position.y, 0);
      this.ghost.renderOrder = 11;
      this.scene.add(this.ghost);
    }
    this.requestRender();
  }

  // ---- Servo handles (Dalton, 2026-10-28: "like Tinkercad", the same feel as the plane rings) -------
  // Grab the see-through servo and drag it: it sticks to whichever face of its model is under the
  // pointer. A ring round it turns it, in 5° steps. main.js owns the servo; this only reports moves.

  /** { model, center (bed mm), normal, radius } puts the spin ring there; null hides it. */
  setServoHandle(h) {
    if (!this.servoRing) {
      const group = new THREE.Group();
      const vis = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 128), new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false, transparent: true, opacity: 0.95 }));
      vis.renderOrder = 12;
      const hit = new THREE.Mesh(new THREE.TorusGeometry(1, 0.1, 6, 64), new THREE.MeshBasicMaterial({ visible: false }));
      group.add(vis, hit);
      group.visible = false;
      this.servoRing = { group, vis, hit };
      this.scene.add(group);
    }
    this.servoHandle = h?.center ? h : null;
    const r = this.servoRing;
    r.group.visible = !!this.servoHandle && this.stage !== 'preview';
    if (this.servoHandle) {
      const n = h.normal.clone().normalize();
      r.group.position.copy(h.center).addScaledVector(n, 0.8); // just off the face, so it never hides in it
      r.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      r.group.scale.setScalar(h.radius);
    }
    this.requestRender();
  }

  /** 'spin' over the ring, 'move' over the see-through servo, else null. */
  hitServo(e) {
    if (!this.servoHandle || !this.ghost) return null;
    this.setRay(e);
    if (this.raycaster.intersectObject(this.servoRing.hit, false).length) return 'spin';
    if (this.raycaster.intersectObject(this.ghost, false).length) return 'move';
    return null;
  }

  startServoDrag(e, kind) {
    const h = this.servoHandle;
    const n = h.normal.clone().normalize();
    const d = { kind, model: h.model, n, center: this.servoRing.group.position.clone(), total: 0, snapped: 0 };
    if (kind === 'spin') {
      d.u = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1).cross(n).normalize() : new THREE.Vector3(1, 0, 0);
      d.w = n.clone().cross(d.u);
      d.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, d.center);
      const look = d.center.clone().sub(this.camera.position).normalize();
      if (Math.abs(look.dot(n)) < 0.3) d.screenY = e.clientY; // seen edge-on: drag up or down
      else {
        this.servoDrag = d;
        const a = this.planeRingAngleFor(e, d);
        if (a === null) {
          this.servoDrag = null;
          return false;
        }
        d.last = a;
      }
    }
    this.servoDrag = d;
    this.canvas.style.cursor = kind === 'spin' ? 'alias' : 'move';
    return true;
  }

  planeRingAngleFor(e, d) {
    this.setRay(e);
    const p = this.raycaster.ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!p) return null;
    const v = p.sub(d.center);
    return Math.atan2(v.dot(d.w), v.dot(d.u));
  }

  moveServoDrag(e) {
    const d = this.servoDrag;
    if (d.kind === 'move') {
      // the face under the pointer, on this servo's model only
      this.setRay(e);
      const side = d.model.material.side;
      d.model.material.side = THREE.FrontSide;
      const hit = this.raycaster.intersectObject(d.model.mesh, false)[0];
      d.model.material.side = side;
      if (hit) {
        d.moved = true;
        this.emit('servomove', { point: hit.point, normal: this.worldNormal(d.model, hit.face.normal) });
      }
      return;
    }
    if (d.screenY !== undefined) d.total = THREE.MathUtils.degToRad((d.screenY - e.clientY) / 2);
    else {
      const a = this.planeRingAngleFor(e, d);
      if (a === null) return;
      let delta = a - d.last;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      if (delta < -Math.PI) delta += 2 * Math.PI;
      d.last = a;
      d.total += delta;
    }
    const deg = Math.round(THREE.MathUtils.radToDeg(d.total) / 5) * 5;
    if (deg !== d.snapped) {
      this.emit('servospin', { delta: deg - d.snapped });
      d.snapped = deg;
    }
    const rect = this.canvas.getBoundingClientRect();
    this.angleLabel.textContent = `${deg > 0 ? '+' : ''}${deg}°`;
    this.angleLabel.style.left = `${e.clientX - rect.left + 16}px`;
    this.angleLabel.style.top = `${e.clientY - rect.top - 10}px`;
    this.angleLabel.hidden = false;
  }

  endServoDrag() {
    this.servoDrag = null;
    this.angleLabel.hidden = true;
    this.canvas.style.cursor = '';
    this.emit('servodone'); // the panel checks the new spot (thickness, edges)
  }

  /**
   * Swap `model` for a new shape (model mm corners), keeping its name, scale and place on the bed. One
   * Undo step. Returns the new model, or null when the plate would pass the slicer's triangle limit.
   */
  replaceModel(model, mm, label) {
    const index = this.models.indexOf(model);
    if (index < 0) return null;
    if (this.trianglesAfterSplit(model, [{ positions: mm }]) > LIMITS.maxTriangles) return null;
    const s = model.mesh.scale;
    const p = new Float32Array(mm.length);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < mm.length; i += 3) {
      p[i] = mm[i] / s.x;
      p[i + 1] = mm[i + 1] / s.y;
      p[i + 2] = mm[i + 2] / s.z;
      if (mm[i] < x0) x0 = mm[i];
      if (mm[i] > x1) x1 = mm[i];
      if (mm[i + 1] < y0) y0 = mm[i + 1];
      if (mm[i + 1] > y1) y1 = mm[i + 1];
    }
    const m = new Model(model.name, p); // centres itself: move it back by how far its middle moved
    m.fileBase = model.fileBase ?? model.name;
    m.mesh.scale.copy(s);
    m.position.set(model.position.x + (x0 + x1) / 2, model.position.y + (y0 + y1) / 2, 0);
    this.paint(m);
    this.detach(model);
    this.attach(m, index);
    const place = m.position.clone();
    this.record({
      label,
      undo: () => {
        this.detach(m);
        this.attach(model, index);
      },
      redo: () => {
        this.detach(model);
        m.position.copy(place);
        this.attach(m, index);
      },
      models: [model, m],
    });
    this.select(m);
    this.changed();
    return m;
  }

  select(model) {
    this.selectMany(model ? [model] : [], model ?? null);
  }

  /** Ctrl + click: add a model to the selection, or take it out. */
  toggleSelect(model) {
    const next = new Set(this.selection);
    if (next.has(model)) next.delete(model);
    else next.add(model);
    const list = [...next];
    this.selectMany(list, next.has(model) ? model : (list.at(-1) ?? null));
  }

  selectAll() {
    this.selectMany(this.models, this.models.at(-1) ?? null);
  }

  selectMany(models, primary) {
    this.selection = new Set(models);
    this.selected = primary && this.selection.has(primary) ? primary : null;
    for (const m of this.models) this.tint(m);
    this.updateSelectionBox();
    this.updateRings();
    this.requestRender();
    this.emit('select', this.selected);
  }

  /** Selected models in plate order. */
  get selectedList() {
    return this.models.filter((m) => this.selection.has(m));
  }

  tint(model) {
    const mat = model.material;
    mat.color.copy(model.outside ? OUTSIDE_TINT : new THREE.Color(1, 1, 1));
    mat.emissive.set(this.selection.has(model) ? 0x2a1405 : 0x000000);
  }

  // One blue box per selected model (red if it does not fit).
  updateSelectionBox() {
    const list = this.stage === 'preview' ? [] : this.selectedList;
    while (this.selectionBoxes.length < list.length) {
      const b = new THREE.Box3Helper(new THREE.Box3(), 0x2f81f7);
      this.scene.add(b);
      this.selectionBoxes.push(b);
    }
    this.selectionBoxes.forEach((box, i) => {
      const m = list[i];
      box.visible = !!m;
      if (!m) return;
      const s = m.size;
      const p = m.position;
      box.box.min.set(p.x - s.x / 2, p.y - s.y / 2, 0);
      box.box.max.set(p.x + s.x / 2, p.y + s.y / 2, s.z);
      box.material.color.set(m.outside ? 0xe5484d : 0x2f81f7);
    });
  }

  // ---- Actions on every selected model (one Undo step each) ---------------------------------

  forSelected(label, fn) {
    const list = this.selectedList;
    if (!list.length) return;
    this.transaction(label, () => list.forEach(fn));
  }

  /** Slide every selected model together so the group's middle is the bed's middle. */
  centerSelected() {
    const list = this.selectedList;
    if (!list.length) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const m of list) {
      const s = m.size;
      minX = Math.min(minX, m.position.x - s.x / 2);
      maxX = Math.max(maxX, m.position.x + s.x / 2);
      minY = Math.min(minY, m.position.y - s.y / 2);
      maxY = Math.max(maxY, m.position.y + s.y / 2);
    }
    const dx = -(minX + maxX) / 2;
    const dy = -(minY + maxY) / 2;
    this.forSelected('center', (m) => this.setPosition(m, Math.round((m.position.x + dx) * 10) / 10, Math.round((m.position.y + dy) * 10) / 10));
  }

  removeSelected() {
    this.forSelected('delete', (m) => this.remove(m));
  }

  /**
   * Copy every selected model `count` times (one Undo step). Each copy goes to a free spot on the
   * bed. Returns { copies, noRoom }: noRoom = copies that found no free spot (they sit in the middle).
   */
  duplicateSelected(count = 1) {
    const list = this.selectedList;
    const copies = [];
    let noRoom = 0;
    if (!list.length || !(count >= 1)) return { copies, noRoom };
    const label = count > 1 ? `${count} copies` : 'copy';
    this.transaction(label, () => {
      for (let i = 0; i < count; i++) {
        for (const m of list) {
          const c = this.duplicate(m);
          copies.push(c);
          if (!c.fitted) noRoom++;
          delete c.fitted;
        }
      }
    });
    if (copies.length > 1) this.selectMany(copies, copies.at(-1));
    return { copies, noRoom };
  }

  // Paint faces that will need support red. Runs after any turn, mirror or scale.
  paint(model) {
    const p = model.geometry.attributes.position.array;
    const c = model.geometry.attributes.color.array;
    const s = model.mesh.scale;
    let area = 0;
    for (let i = 0; i < p.length; i += 9) {
      const a = this.overhangArea(p, i, s);
      area += a;
      const col = a ? OVERHANG_COLOR : MODEL_COLOR;
      for (let k = 0; k < 9; k += 3) {
        c[i + k] = col.r; c[i + k + 1] = col.g; c[i + k + 2] = col.b;
      }
    }
    model.overhangArea = area;
    model.geometry.attributes.color.needsUpdate = true;
  }

  // ---- Support check (for the advice in the settings panel) ---------------------------------
  // Red faces need support. Tree supports "touching build plate" can only grow straight up from the
  // bed, so a red face with the model (or another model) under it, like the inside of an arch or
  // under a chin over a body, cannot be reached: it needs supports "everywhere". Found by a ray
  // straight down from red faces (up to SUPPORT_SAMPLES of them, by area). Runs when the browser
  // is idle after a change, and only once every model has its search tree (otherwise too slow);
  // emits 'supportinfo' { red, overModel } in mm², or overModel null when not known yet.

  scheduleSupportCheck() {
    clearTimeout(this.supportTimer);
    this.supportTimer = setTimeout(() => idle(() => this.checkSupport(), { timeout: 2000 }), 250);
  }

  checkSupport() {
    if (this.drag || this.ringDrag) return this.scheduleSupportCheck();
    const red = this.models.reduce((a, m) => a + m.overhangArea, 0);
    const ready = this.models.every((m) => m.geometry.boundsTree || m.triangles <= 5000);
    if (!red || !ready) {
      this.emit('supportinfo', { red, overModel: red ? null : 0 });
      return;
    }
    this.scene.updateMatrixWorld();
    const meshes = this.models.map((m) => m.mesh);
    // Points on the red faces, [x, y, z, area each stands for] in plate mm. A big face (CAD models
    // have huge flat triangles) gets several points spread over it, about one per 16 mm².
    const faces = [];
    for (const m of this.models) {
      const p = m.geometry.attributes.position.array;
      const s = m.mesh.scale;
      const o = m.position;
      for (let i = 0; i < p.length; i += 9) {
        const area = this.overhangArea(p, i, s);
        if (!area) continue;
        const n = Math.min(SPREAD.length, Math.ceil(area / 16));
        for (let k = 0; k < n; k++) {
          const [a, b, c] = SPREAD[k];
          faces.push([
            o.x + (a * p[i] + b * p[i + 3] + c * p[i + 6]) * s.x,
            o.y + (a * p[i + 1] + b * p[i + 4] + c * p[i + 7]) * s.y,
            (a * p[i + 2] + b * p[i + 5] + c * p[i + 8]) * s.z,
            area / n,
          ]);
        }
      }
    }
    const step = Math.max(1, Math.ceil(faces.length / SUPPORT_SAMPLES));
    const down = new THREE.Vector3(0, 0, -1);
    const from = new THREE.Vector3();
    let sampled = 0, blocked = 0;
    this.raycaster.firstHitOnly = true;
    for (let k = 0; k < faces.length; k += step) {
      const [x, y, z, area] = faces[k];
      sampled += area;
      from.set(x, y, z - 0.05);
      this.raycaster.set(from, down);
      this.raycaster.far = Math.max(0, z - ON_BED_MM);
      if (this.raycaster.intersectObjects(meshes, false).length) blocked += area;
    }
    this.raycaster.far = Infinity;
    this.emit('supportinfo', { red, overModel: sampled ? (blocked / sampled) * red : 0 });
  }

  /** Area (mm²) of the triangle at p[i..i+8] if it needs support, else 0. Same test as paint(). */
  overhangArea(p, i, s) {
    const ax = p[i] * s.x, ay = p[i + 1] * s.y, az = p[i + 2] * s.z;
    const ux = p[i + 3] * s.x - ax, uy = p[i + 4] * s.y - ay, uz = p[i + 5] * s.z - az;
    const vx = p[i + 6] * s.x - ax, vy = p[i + 7] * s.y - ay, vz = p[i + 8] * s.z - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    const minZ = Math.min(az, p[i + 5] * s.z, p[i + 8] * s.z);
    return nz / len < -this.overhangCos && minZ > ON_BED_MM ? len / 2 : 0;
  }

  limits() {
    const { x, y } = this.printer.bed;
    const m = this.printer.edgeMarginMm;
    return { x: x / 2 - m, y: y / 2 - m };
  }

  checkFit(model) {
    const s = model.size;
    const p = model.position;
    const lim = this.limits();
    const eps = 1e-3;
    const reasons = [];
    if (s.x > lim.x * 2 + eps || s.y > lim.y * 2 + eps) reasons.push('too wide for the bed');
    else if (Math.abs(p.x) + s.x / 2 > lim.x + eps || Math.abs(p.y) + s.y / 2 > lim.y + eps) reasons.push('hanging off the bed');
    if (s.z > this.printer.bed.z + eps) reasons.push('too tall for the printer');
    const wasOutside = model.outside;
    model.outside = reasons.length > 0;
    model.fitProblem = reasons.join(' and ');
    if (wasOutside !== model.outside) this.tint(model);
    return !model.outside;
  }

  // Put the model somewhere it does not overlap others: centre first, then outward in rings.
  placeFree(model) {
    const lim = this.limits();
    const s = model.size;
    const gap = 6;
    const others = this.models.filter((m) => m !== model);
    const hits = (x, y) => others.some((o) => {
      const os = o.size;
      return Math.abs(o.position.x - x) < (os.x + s.x) / 2 + gap && Math.abs(o.position.y - y) < (os.y + s.y) / 2 + gap;
    });
    const inside = (x, y) => Math.abs(x) + s.x / 2 <= lim.x && Math.abs(y) + s.y / 2 <= lim.y;
    // Out to the bed's corners (a 280 mm bed's corner is ~198 mm from the middle).
    const reach = Math.ceil(Math.hypot(lim.x, lim.y));
    for (let r = 0; r <= reach; r += 5) {
      const steps = r === 0 ? 1 : Math.ceil((2 * Math.PI * r) / 5);
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2 - Math.PI / 2;
        const x = Math.round(r * Math.cos(a));
        const y = Math.round(r * Math.sin(a));
        if (inside(x, y) && !hits(x, y)) {
          model.position.set(x, y, 0);
          return true;
        }
      }
    }
    model.position.set(0, 0, 0);
    return false;
  }

  /** placeFree, as one recorded move (for changes after the model is already on the plate). */
  moveToFreeSpot(model) {
    const start = model.position.clone();
    this.placeFree(model);
    const { x, y } = model.position;
    model.position.copy(start);
    this.setPosition(model, x, y);
  }

  /** Tidy every model into rows, biggest first, centred on the bed. */
  arrangeAll() {
    if (!this.models.length) return;
    const before = this.models.map((m) => [m, m.position.x, m.position.y]);
    const gap = 8;
    const lim = this.limits();
    const items = [...this.models].sort((a, b) => b.size.x * b.size.y - a.size.x * a.size.y);
    const rows = [];
    let row = { items: [], width: 0, depth: 0 };
    for (const m of items) {
      const s = m.size;
      if (row.items.length && row.width + gap + s.x > lim.x * 2) {
        rows.push(row);
        row = { items: [], width: 0, depth: 0 };
      }
      row.items.push(m);
      row.width += (row.items.length > 1 ? gap : 0) + s.x;
      row.depth = Math.max(row.depth, s.y);
    }
    rows.push(row);
    const totalDepth = rows.reduce((d, r) => d + r.depth, 0) + gap * (rows.length - 1);
    let y = totalDepth / 2;
    for (const r of rows) {
      let x = -r.width / 2;
      for (const m of r.items) {
        const s = m.size;
        m.position.set(x + s.x / 2, y - r.depth / 2, 0);
        x += s.x + gap;
      }
      y -= r.depth + gap;
    }
    const after = this.models.map((m) => [m, m.position.x, m.position.y]);
    const put = (list) => list.forEach(([m, px, py]) => m.position.set(px, py, 0));
    this.record({ label: 'arrange', undo: () => put(before), redo: () => put(after) });
    this.changed();
  }

  setPosition(model, x, y) {
    const ox = model.position.x;
    const oy = model.position.y;
    if (ox === x && oy === y) return;
    model.position.set(x, y, 0);
    this.record({ label: 'move', undo: () => model.position.set(ox, oy, 0), redo: () => model.position.set(x, y, 0) });
    this.changed();
  }

  /** Move by a few mm (arrow keys). */
  nudge(model, dx, dy) {
    if (!model) return;
    const r = (v) => Math.round(v * 10) / 10;
    this.setPosition(model, r(model.position.x + dx), r(model.position.y + dy));
  }

  /** Scale in percent per axis (100 = as loaded). */
  setScale(model, sx, sy, sz) {
    const before = model.mesh.scale.clone();
    const after = new THREE.Vector3(sx / 100, sy / 100, sz / 100);
    const put = (v) => {
      model.mesh.scale.copy(v);
      this.paint(model);
    };
    put(after);
    this.record({ label: 'scale', undo: () => put(before), redo: () => put(after) });
    this.changed();
  }

  // Bake a turn or mirror into the model, recorded for Undo as its inverse.
  turn(model, matrix, label) {
    const inverse = matrix.clone().invert();
    const apply = (m) => {
      bake(model, m);
      this.paint(model);
    };
    apply(matrix);
    this.record({ label, undo: () => apply(inverse), redo: () => apply(matrix) });
    this.changed();
  }

  rotate(model, axis, degrees) {
    const m = new THREE.Matrix4();
    const r = THREE.MathUtils.degToRad(degrees);
    if (axis === 'x') m.makeRotationX(r);
    else if (axis === 'y') m.makeRotationY(r);
    else m.makeRotationZ(r);
    // Scale is along the printer's axes, so turning a squashed model keeps it squashed along the
    // same printer axis. Uniform scale (the usual case) is unaffected.
    this.turn(model, m, 'turn');
  }

  mirror(model, axis) {
    const m = new THREE.Matrix4().makeScale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1, axis === 'z' ? -1 : 1);
    this.turn(model, m, 'mirror');
  }

  /** Back to how the file loaded: turns and mirrors undone. Scale and position kept. */
  resetTurns(model) {
    const arr = model.geometry.attributes.position.array;
    const before = arr.slice();
    const put = (src) => {
      arr.set(src);
      normalize(model);
      this.paint(model);
    };
    put(model.original);
    this.record({ label: 'undo turns', undo: () => put(before), redo: () => put(model.original) });
    this.changed();
  }

  /** Turn the model so this direction (in model space) points straight down. */
  pointDown(model, normal) {
    const n = normal.clone().normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, -1));
    this.turn(model, new THREE.Matrix4().makeRotationFromQuaternion(q), 'lay flat');
  }

  /**
   * "Biggest flat side down": group faces by which way they point, add up their area, and put the
   * direction with the most flat area on the bed. Good for Tinkercad-style parts.
   */
  layFlatAuto(model) {
    const p = model.geometry.attributes.position.array;
    // Directions rounded to 1/40 on each axis, packed into one number per bucket.
    const index = new Map();
    const area = [], nx = [], ny = [], nz = [];
    for (let i = 0; i < p.length; i += 9) {
      const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
      const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const len = Math.hypot(cx, cy, cz);
      if (len < 2e-9) continue;
      const key = (Math.round((cx / len) * 40) + 64) * 16384 + (Math.round((cy / len) * 40) + 64) * 128 + (Math.round((cz / len) * 40) + 64);
      let k = index.get(key);
      if (k === undefined) {
        k = area.length;
        index.set(key, k);
        area.push(0); nx.push(0); ny.push(0); nz.push(0);
      }
      area[k] += len / 2;
      nx[k] += cx / 2; // cross/2 = unit normal * triangle area
      ny[k] += cy / 2;
      nz[k] += cz / 2;
    }
    let best = -1;
    for (let k = 0; k < area.length; k++) if (best < 0 || area[k] > area[best]) best = k;
    if (best >= 0) this.pointDown(model, new THREE.Vector3(nx[best], ny[best], nz[best]));
  }

  get supportAngle() {
    return this.supportAngleDeg ?? this.printer.supportAngleDeg;
  }

  /** Faces leaning past this angle from straight up are painted red (they will get support). */
  setSupportAngle(degrees) {
    if (degrees === this.supportAngle) return;
    this.supportAngleDeg = degrees;
    this.overhangCos = Math.cos(THREE.MathUtils.degToRad(90 - degrees));
    for (const m of this.models) this.paint(m);
    this.scheduleSupportCheck();
    this.requestRender();
  }

  startLayFlatPick(on = true) {
    this.layFlatPicking = on;
    this.canvas.style.cursor = on ? 'crosshair' : '';
    this.emit('layflatpick', on);
  }

  /** Make the model fit inside the bed (with margin), keeping its shape. */
  /** Shrink a model that is too big for the printer (keeping its shape). One that fits is left
   *  alone. `center`: also move it to the middle (not for a group, or they would pile up). */
  scaleToFit(model, { center = true } = {}) {
    const s = model.size;
    const lim = this.limits();
    const fit = Math.min((lim.x * 2) / s.x, (lim.y * 2) / s.y, this.printer.bed.z / s.z);
    const f = fit >= 1 ? 1 : fit * 0.98;
    const sc = model.mesh.scale;
    this.transaction('fit to bed', () => {
      if (f !== 1) this.setScale(model, sc.x * f * 100, sc.y * f * 100, sc.z * f * 100);
      if (center) this.setPosition(model, 0, 0);
    });
  }

  frameSelection() {
    const list = this.selectedList;
    if (!list.length) return this.setView('home');
    const box = new THREE.Box3();
    for (const m of list) {
      const s = m.size;
      box.expandByPoint(new THREE.Vector3(m.position.x - s.x / 2, m.position.y - s.y / 2, 0));
      box.expandByPoint(new THREE.Vector3(m.position.x + s.x / 2, m.position.y + s.y / 2, s.z));
    }
    this.frameBox(box);
  }

  /** Point the camera at a box (world coordinates), keeping the current viewing direction. */
  frameBox(box) {
    const size = box.getSize(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z, 20);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const target = box.getCenter(new THREE.Vector3());
    this.camera.position.copy(target.clone().addScaledVector(dir, r * 3.2));
    this.controls.target.copy(target);
    this.controls.update();
    this.requestRender();
  }

  // ---- Pointer ------------------------------------------------------------------------------

  setRay(e) {
    // Positions may have changed since the last frame (Undo, typing a number); picking must use
    // where the models are now, not where they were last drawn.
    this.scene.updateMatrixWorld();
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  /**
   * What is under the pointer. `hover`: only for the cursor, so a model still waiting for its
   * search tree counts as hit if the pointer is over its box (never slow).
   */
  pick(e, { hover = false } = {}) {
    this.setRay(e);
    const box = new THREE.Box3();
    const candidates = this.models.filter((m) => {
      box.copy(m.geometry.boundingBox).applyMatrix4(m.mesh.matrixWorld);
      return this.raycaster.ray.intersectsBox(box);
    });
    if (hover) {
      // Box answer for models without a tree, a real test for the rest (fast either way).
      const boxOnly = candidates.find((m) => !m.geometry.boundsTree);
      if (boxOnly) return { model: boxOnly };
    }
    this.raycaster.firstHitOnly = true;
    const hit = this.raycaster.intersectObjects(candidates.map((m) => m.mesh), false)
      .sort((a, b) => a.distance - b.distance)[0];
    return hit ? { model: hit.object.userData.model, point: hit.point, face: hit.face } : null;
  }

  groundPoint(e, z) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -z);
    return this.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  }

  /** True while a model or a rotate ring is being dragged: plate keys must wait. */
  get busy() {
    return !!(this.drag || this.ringDrag || this.planeDrag || this.servoDrag);
  }

  onPointerDown(e) {
    if (this.busy) {
      // A second finger (touch screen) while dragging: ignore it, or the drag would restart
      // without recording the first move.
      e.stopImmediatePropagation();
      return;
    }
    this.down = { x: e.clientX, y: e.clientY };
    if (e.button === 2) this.rightDown = { x: e.clientX, y: e.clientY };
    if (this.stage === 'preview') return; // the camera still works; models cannot be touched
    if (e.button !== 0 || e.shiftKey) return; // right-drag and Shift + drag pan the camera
    if (!this.layFlatPicking && !(e.ctrlKey || e.metaKey)) {
      const grab = this.hitServo(e);
      if (grab && this.startServoDrag(e, grab)) {
        e.stopImmediatePropagation();
        this.down = null;
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
      const tilt = this.hitPlaneRing(e);
      if (tilt && this.startPlaneRingDrag(e, tilt)) {
        e.stopImmediatePropagation();
        this.down = null;
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
      const axis = this.hitRing(e);
      if (axis && this.startRingDrag(e, axis)) {
        e.stopImmediatePropagation();
        this.down = null;
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    const hit = this.pick(e);
    if ((e.ctrlKey || e.metaKey) && !this.layFlatPicking) {
      // Ctrl + click on a model adds it to the selection; Ctrl + drag on empty space pans.
      if (!hit) return;
      e.stopImmediatePropagation();
      this.down = null;
      this.toggleSelect(hit.model);
      return;
    }
    if (this.layFlatPicking) {
      e.stopImmediatePropagation();
      this.down = null; // the model turns away from the cursor; this click must not deselect it
      if (hit) {
        this.select(hit.model);
        // face.normal is in model space, which already includes turns (they are baked in).
        this.pointDown(hit.model, hit.face.normal);
      }
      this.startLayFlatPick(false);
      return;
    }
    if (!hit) return;
    e.stopImmediatePropagation();
    // Grabbing one of several selected models drags them all.
    if (this.selection.has(hit.model)) this.selectMany([...this.selection], hit.model);
    else this.select(hit.model);
    const ground = this.groundPoint(e, hit.point.z);
    if (!ground) return;
    this.drag = {
      model: hit.model,
      models: this.selectedList.map((m) => ({ m, start: m.position.clone() })),
      ground,
      z: hit.point.z,
      moved: false,
    };
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.style.cursor = 'grabbing';
  }

  onPointerMove(e) {
    if (this.servoDrag) {
      this.moveServoDrag(e);
      return;
    }
    if (this.planeDrag) {
      this.movePlaneRingDrag(e);
      return;
    }
    if (this.ringDrag) {
      this.moveRingDrag(e);
      return;
    }
    if (this.drag) {
      const g = this.groundPoint(e, this.drag.z);
      if (!g) return;
      // Allowed off the bed (it turns grey), but not so far it gets lost.
      const reach = this.printer.bed.x / 2 + 80;
      const clamp = (v) => Math.max(-reach, Math.min(reach, Math.round(v * 10) / 10));
      const dx = g.x - this.drag.ground.x;
      const dy = g.y - this.drag.ground.y;
      for (const { m, start } of this.drag.models) {
        m.position.set(clamp(start.x + dx), clamp(start.y + dy), 0);
        this.checkFit(m);
      }
      this.drag.moved = true;
      this.updateSelectionBox();
      this.updateRings();
      this.requestRender();
      this.emit('dragging', this.drag.model);
      return;
    }
    if (this.layFlatPicking || e.buttons || this.stage === 'preview') return;
    // Hover cursor, at most every 80 ms: raycasting a big model on every mouse move is slow.
    const now = performance.now();
    if (now - (this.lastHover ?? 0) < 80) return;
    this.lastHover = now;
    const sv = this.hitServo(e);
    const ring = sv === 'spin' || this.hitPlaneRing(e) || this.hitRing(e);
    this.canvas.style.cursor = sv === 'move' ? 'move' : ring ? 'alias' : this.pick(e, { hover: true }) ? 'grab' : '';
  }

  onPointerUp(e) {
    if (this.servoDrag) {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      this.endServoDrag();
      return;
    }
    if (this.planeDrag) {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      this.endPlaneRingDrag();
      return;
    }
    if (this.ringDrag) {
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      this.endRingDrag();
      return;
    }
    if (this.drag) {
      const { moved, models } = this.drag;
      this.drag = null;
      this.canvas.style.cursor = 'grab';
      if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
      if (moved) {
        // One Undo step for the whole drag, however many models moved.
        this.transaction('move', () => {
          for (const { m, start } of models) {
            const { x, y } = m.position;
            m.position.copy(start);
            this.setPosition(m, x, y);
          }
        });
      }
      return;
    }
    if (this.stage === 'preview') return;
    // A plain click (not a camera drag, not Ctrl/Shift) on empty space clears the selection.
    const plain = !(e.ctrlKey || e.metaKey || e.shiftKey);
    if (plain && this.down && e.button === 0 && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 5) {
      if (!this.pick(e)) this.select(null);
    }
    this.down = null;
  }

  // Right-click (or a long press on a touch screen) asks the page for a menu: emits 'menu' with the
  // model under the pointer (selected first, like Cura) or null for empty space. A right-drag pans
  // the camera instead, so it gets no menu. (Windows sends the event after the button comes up,
  // Mac and Chromebooks while it is down: either way it is measured from where it went down.)
  onContextMenu(e) {
    e.preventDefault();
    const start = this.rightDown;
    this.rightDown = null;
    if (this.stage === 'preview' || this.ringDrag || this.layFlatPicking) return;
    if (this.drag) {
      if (this.drag.moved) return;
      // A long press on a model starts a drag that never moved: drop it and show the menu.
      this.drag = null;
      this.canvas.style.cursor = '';
    }
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 5) return;
    const hit = this.pick(e);
    if (hit && !this.selection.has(hit.model)) this.select(hit.model);
    const normal = hit?.face ? this.worldNormal(hit.model, hit.face.normal) : null;
    this.emit('menu', { model: hit?.model ?? null, point: hit?.point ?? null, normal, x: e.clientX, y: e.clientY });
  }

  // ---- Saving the plate in the browser (plate-store.js) --------------------------------------

  /** Everything needed to rebuild the plate: shapes (with turns baked in), originals, scale, place. */
  snapshot() {
    return this.models.map((m) => ({
      name: m.name,
      fileBase: m.fileBase,
      positions: m.geometry.attributes.position.array.slice(),
      original: m.original,
      scale: [m.mesh.scale.x, m.mesh.scale.y, m.mesh.scale.z],
      position: [m.position.x, m.position.y],
    }));
  }

  /** Put saved models back. Not an Undo step: the history starts fresh. */
  restore(items) {
    for (const it of items) {
      const m = new Model(it.name, it.positions);
      m.original = it.original;
      m.fileBase = it.fileBase;
      m.mesh.scale.set(...it.scale);
      m.position.set(it.position[0], it.position[1], 0);
      this.paint(m);
      m.mesh.visible = this.stage !== 'preview';
      this.models.push(m);
      this.scene.add(m.mesh);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.select(null);
    this.changed();
    this.emit('history');
  }

  // ---- Preview: G-code layers ---------------------------------------------------------------
  // One thick-line object per line type (outer wall, infill, ...). All of a type's lines are in one
  // buffer in layer order, so showing layers 0..n is just "draw the first k lines".

  setPreview(parsed) {
    this.clearPreview();
    const group = new THREE.Group();
    // G-code is in printer coordinates (front-left = 0,0); the bed is drawn centred on 0,0.
    group.position.set(-this.printer.bed.x / 2, -this.printer.bed.y / 2, 0);
    this.previewParts = parsed.types.map((t, i) => {
      if (!t.segments.length) return null;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(t.segments);
      const material = new LineMaterial({ color: LINE_TYPES[i].color, linewidth: 2.2 });
      const lines = new LineSegments2(geometry, material);
      lines.frustumCulled = false;
      group.add(lines);
      return { lines, geometry, material, layerStart: t.layerStart };
    });
    this.preview = parsed;
    this.previewGroup = group;
    group.visible = this.stage === 'preview';
    this.scene.add(group);
    this.setPreviewLayer(parsed.layers.length - 1);
    // Zoom to the printed part (G-code coordinates shifted to the centred bed).
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const t of parsed.types) {
      const a = t.segments;
      for (let i = 0; i < a.length; i += 3) box.expandByPoint(v.set(a[i], a[i + 1], a[i + 2]));
    }
    if (!box.isEmpty()) {
      box.min.z = 0;
      box.translate(group.position);
      this.frameBox(box);
    }
  }

  clearPreview() {
    if (!this.previewGroup) return;
    this.scene.remove(this.previewGroup);
    for (const p of this.previewParts) {
      if (!p) continue;
      p.geometry.dispose();
      p.material.dispose();
    }
    this.previewGroup = null;
    this.previewParts = [];
    this.preview = null;
    this.requestRender();
  }

  /** Show layers 0..n (n counts from 0). */
  setPreviewLayer(n) {
    if (!this.preview) return;
    const last = this.preview.layers.length - 1;
    this.previewLayer = Math.max(0, Math.min(last, Math.round(n)));
    for (const p of this.previewParts) {
      if (p) p.geometry.instanceCount = p.layerStart[this.previewLayer + 1] / 6;
    }
    this.requestRender();
  }

  setPreviewTypeVisible(index, visible) {
    const p = this.previewParts?.[index];
    if (p) p.lines.visible = visible;
    this.requestRender();
  }

  /** 'prepare' shows the models and tools; 'preview' shows the G-code lines instead. */
  setStage(stage) {
    this.stage = stage;
    const preview = stage === 'preview';
    for (const m of this.models) m.mesh.visible = !preview;
    if (this.previewGroup) this.previewGroup.visible = preview;
    for (const b of this.selectionBoxes) b.visible = !preview && b.visible;
    if (preview) this.rings.visible = false;
    else {
      this.updateSelectionBox();
      this.updateRings();
    }
    this.requestRender();
  }

  // ---- Output -------------------------------------------------------------------------------

  /** Every model as one binary STL, in printer coordinates (front-left corner = 0,0). */
  exportPlateSTL() {
    const total = this.models.reduce((n, m) => n + m.triangles, 0);
    const buf = new ArrayBuffer(84 + total * 50);
    const view = new DataView(buf);
    const header = 'uploadmymodel plate';
    for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i));
    view.setUint32(80, total, true);
    let off = 84;
    const ox = this.printer.bed.x / 2;
    const oy = this.printer.bed.y / 2;
    for (const m of this.models) {
      const p = m.geometry.attributes.position.array;
      const s = m.mesh.scale;
      const t = m.position;
      for (let i = 0; i < p.length; i += 9) {
        off += 12; // normal left as 0,0,0: slicers work it out from the corners
        for (let k = 0; k < 9; k += 3) {
          view.setFloat32(off, p[i + k] * s.x + t.x + ox, true);
          view.setFloat32(off + 4, p[i + k + 1] * s.y + t.y + oy, true);
          view.setFloat32(off + 8, p[i + k + 2] * s.z, true);
          off += 12;
        }
        off += 2;
      }
    }
    return buf;
  }
}
