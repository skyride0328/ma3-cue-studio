// 3D 舞台預覽（three.js）：場館模型（GLB）或內建通用舞台、燈具與光束、LED 螢幕畫面
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { beamAngle } from './engine.js';
import { MOUNTS } from './library.js';
import { venue, castRoom, rayHitsAudience } from './venue.js';

const beamVS = `
varying float vAlong; varying vec3 vN; varying vec3 vView;
void main(){
  vAlong = -position.y; // 0 在燈頭，往 -y 延伸
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  vN = normalize(normalMatrix * normal); vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const beamFS = `
uniform vec3 uColor; uniform float uInt; uniform float uLen; uniform float uHaze; uniform float uSY; uniform float uFree;
varying float vAlong; varying vec3 vN; varying vec3 vView;
void main(){
  float a = clamp(vAlong * uSY / 16.0, 0.0, 1.0);
  float edge = pow(abs(dot(normalize(vN), normalize(vView))), 1.6);
  float fall = pow(1.0 - a, 1.7) * (0.35 + 0.65 * exp(-a * 2.5));
  float endF = mix(1.0, 1.0 - smoothstep(0.55, 1.0, vAlong / uLen), uFree);
  float alpha = uInt * edge * fall * uHaze * endF;
  gl_FragColor = vec4(uColor * alpha, alpha);
}`;

function poolTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.55, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const TYPE_K = { beam: 1.5, spot: 0.65, wash: 0.11, par: 0.16, bar: 0.32, blinder: 0.35, strobe: 0.4 };
const POOL_K = { wash: 0.13, bar: 0.45, beam: 0.8, spot: 0.4, par: 0.2 };

export class Stage3D {
  constructor(container) {
    this.el = container;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio)); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    container.appendChild(r.domElement);
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color('#04050a'); this.scene.fog = new THREE.Fog('#04050a', 18, 42);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.1, 300);
    this.controls = new OrbitControls(this.camera, r.domElement); this.controls.enableDamping = true;
    this.haze = 0.65; this.beamGain = 1.0;
    this.pool = poolTexture();
    this.venueRoot = new THREE.Group(); this.scene.add(this.venueRoot);
    this.ledMeshes = []; this.ceilings = [];
    this.ledMat = new THREE.MeshBasicMaterial({ color: '#0d1020', toneMapped: false });
    this.ledAspect = 16 / 9;
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.45, 0.55);
    this.composer.addPass(this.bloom); this.composer.addPass(new OutputPass());
    this.fixtures = []; this.meshes = [];
    this.loader = new GLTFLoader();
    new ResizeObserver(() => this.resize()).observe(container); this.resize();
  }
  view(name) {
    const cam = venue().cameras?.[name] || venue().cameras?.audience; if (!cam) return;
    this.camera.position.set(...cam[0]); this.controls.target.set(...cam[1]); this.controls.update();
    this.curView = name;
  }
  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h); this.composer.setSize(w, h); this.bloom.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  // ---------- 場館 ----------
  async setVenue(v, modelUrl) {
    for (const c of [...this.venueRoot.children]) { this.venueRoot.remove(c); c.traverse?.(o => { o.geometry?.dispose?.(); }); }
    this.ledMeshes = []; this.ceilings = []; this.audMarks = [];
    const S = this.venueRoot, F = v.frame;
    this.scene.fog.near = v.fog?.[0] ?? 18; this.scene.fog.far = v.fog?.[1] ?? 42;
    this.beamLen = v.beamLen || 22;
    const url = modelUrl || v.model;
    if (url) {
      S.add(new THREE.AmbientLight('#8a93ad', 0.55));
      S.add(new THREE.HemisphereLight('#9aa6c8', '#1a1612', 0.45));
      const gltf = await this.loader.loadAsync(url);
      const root = gltf.scene;
      if (v.modelTransform) { const t = v.modelTransform; if (t.zUp) root.rotation.x = -Math.PI / 2; if (t.scale) root.scale.setScalar(t.scale); }
      S.add(root); root.updateMatrixWorld(true);
      const hide = (v.hideAbove || []).map(s => s.toLowerCase());
      root.traverse(o => {
        if (!o.isMesh) return;
        const names = [o.name, o.parent?.name || ''].join(' ');
        const isLed = v.ledMesh ? names.split(' ').some(n => n.startsWith(v.ledMesh)) : /(^|[\s_])(led|screen|螢幕)/i.test(names);
        if (isLed) { this.ledMeshes.push(o); o.material = this.ledMat; }
        else if (hide.some(h => names.toLowerCase().includes(h))) this.ceilings.push(o);
      });
      const box = new THREE.Box3().setFromObject(root);
      this.bbox = { min: box.min.toArray(), max: box.max.toArray() };
    } else {
      this.buildGeneric();
      this.bbox = null;
    }
    // 觀眾區警示（紅色）
    for (const a of v.audience || []) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(a.x1 - a.x0, a.z1 - a.z0), new THREE.MeshBasicMaterial({ color: '#ff2040', transparent: true, opacity: 0, depthWrite: false, depthTest: false }));
      m.rotation.x = -Math.PI / 2; m.position.set((a.x0 + a.x1) / 2, (a.floor ?? v.room.yMin) + 0.03, (a.z0 + a.z1) / 2); m.renderOrder = 5;
      S.add(m); this.audMarks.push(m);
    }
    // 演出者
    const body = new THREE.MeshStandardMaterial({ color: '#2a2c33', roughness: 0.8 });
    for (const [x, z] of v.performers || []) { const p = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 1.1, 4, 8), body); p.position.set(x, F.floorY + 0.8, z); S.add(p); }
    this.layoutLed();
    this.view(this.curView || 'audience');
  }
  // 只量模型大小（匯入場館時估計舞台範圍用）
  async measureModel(url, t = {}) {
    const g = await this.loader.loadAsync(url), root = g.scene;
    if (t.zUp) root.rotation.x = -Math.PI / 2; if (t.scale) root.scale.setScalar(t.scale);
    root.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(root);
    root.traverse(o => o.geometry?.dispose?.());
    return { min: b.min.toArray(), max: b.max.toArray() };
  }
  buildGeneric() {
    const S = this.venueRoot;
    S.add(new THREE.AmbientLight('#8090b0', 0.25));
    const mat = (c, r = 0.9, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
    const stage = new THREE.Mesh(new THREE.BoxGeometry(14, 1, 9), mat('#15161c', 0.6)); stage.position.set(0, -0.5, -0.3); S.add(stage);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(14, 0.04, 0.06), new THREE.MeshBasicMaterial({ color: '#2a2f3d' })); edge.position.set(0, 0.01, 4.17); S.add(edge);
    const aud = new THREE.Mesh(new THREE.PlaneGeometry(26, 14), mat('#0b0c10')); aud.rotation.x = -Math.PI / 2; aud.position.set(0, -1, 11.5); S.add(aud);
    const heads = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.2, 0.5, 4, 8), mat('#1b1d24'), 130); let k = 0;
    for (let row = 0; row < 10; row++) for (let i = 0; i < 13; i++) { const m = new THREE.Matrix4(); m.setPosition(-7.2 + i * 1.2 + (row % 2) * 0.6, -0.45 + row * 0.06, 6.2 + row * 1.0); heads.setMatrixAt(k++, m); }
    S.add(heads);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(16, 10), mat('#101116', 1)); wall.position.set(0, 4.5, -4.75); S.add(wall);
    const led = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 4.05), this.ledMat); led.position.set(0, 3.4, -4.7); S.add(led); this.ledMeshes.push(led);
    const truss = new THREE.MeshStandardMaterial({ color: '#3a3d46', metalness: 0.7, roughness: 0.4 });
    for (const key of ['back', 'mid', 'front']) { const m = MOUNTS[key]; const t = new THREE.Mesh(new THREE.BoxGeometry(m.width + 1.4, 0.3, 0.3), truss); t.position.set(0, m.y + 0.32, m.z); S.add(t); }
    for (const x of [-7, 7]) { const t = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.5, 0.3), truss); t.position.set(x, 3.25, 0.5); S.add(t); }
  }
  // LED 面：每一塊用自己的平面投影 UV，畫面以「填滿裁切」貼上
  layoutLed() {
    const A = this.ledAspect || 16 / 9;
    for (const m of this.ledMeshes) {
      const g = m.geometry, pos = g.attributes.position; if (!pos) continue;
      if (m.geometry.type === 'PlaneGeometry') { // 內建平面已有 UV
        const w = m.geometry.parameters.width, h = m.geometry.parameters.height, uv = g.attributes.uv;
        const [su, sv, ou, ov] = cover(w / h, A);
        for (let i = 0; i < uv.count; i++) { const u0 = (pos.getX(i) / w) + 0.5, v0 = (pos.getY(i) / h) + 0.5; uv.setXY(i, ou + u0 * su, ov + v0 * sv); }
        uv.needsUpdate = true; continue;
      }
      m.updateMatrixWorld(true);
      const nrm = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), tmp = new THREE.Vector3();
      const W = m.matrixWorld, idx = g.index;
      const tri = i => idx ? idx.getX(i) : i, triN = idx ? idx.count / 3 : pos.count / 3;
      for (let t = 0; t < triN; t++) {
        a.fromBufferAttribute(pos, tri(3 * t)).applyMatrix4(W); b.fromBufferAttribute(pos, tri(3 * t + 1)).applyMatrix4(W); c.fromBufferAttribute(pos, tri(3 * t + 2)).applyMatrix4(W);
        tmp.subVectors(b, a).cross(c.clone().sub(a)); if (tmp.z > 0) nrm.add(tmp); // 朝觀眾的面
      }
      if (nrm.lengthSq() < 1e-9) nrm.set(0, 0, 1); nrm.normalize();
      const up = new THREE.Vector3(0, 1, 0), U = up.clone().cross(nrm).normalize(), Vv = nrm.clone().cross(U).normalize();
      if (U.lengthSq() < 0.5) U.set(1, 0, 0);
      const us = [], vs = [];
      for (let i = 0; i < pos.count; i++) { tmp.fromBufferAttribute(pos, i).applyMatrix4(W); us.push(tmp.dot(U)); vs.push(tmp.dot(Vv)); }
      const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
      const [su, sv, ou, ov] = cover((u1 - u0) / Math.max(1e-3, v1 - v0), A);
      const uvArr = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) { uvArr[2 * i] = ou + (us[i] - u0) / Math.max(1e-6, u1 - u0) * su; uvArr[2 * i + 1] = ov + (vs[i] - v0) / Math.max(1e-6, v1 - v0) * sv; }
      g.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    }
  }
  // tex：THREE.Texture 或 null（純色）；aspect：畫面寬高比；level：亮度 0..1
  setLedContent(tex, aspect, level = 0.9, color) {
    if (tex !== this.ledMat.map) { this.ledMat.map = tex || null; this.ledMat.needsUpdate = true; }
    if (aspect && Math.abs(aspect - this.ledAspect) > 0.01) { this.ledAspect = aspect; this.layoutLed(); }
    if (tex) this.ledMat.color.setScalar(level);
    else this.ledMat.color.setRGB(...(color || [0.02, 0.025, 0.05]));
  }
  setLedWall(on) { for (const m of this.ledMeshes) m.visible = on !== false; }
  // ---------- 燈具 ----------
  setFixtures(fixtures) {
    for (const m of this.meshes) { this.scene.remove(m.root); this.scene.remove(m.beam); this.scene.remove(m.poolM); }
    this.fixtures = fixtures; this.meshes = [];
    const body = new THREE.MeshStandardMaterial({ color: '#22242b', metalness: 0.5, roughness: 0.5 });
    const len = this.beamLen || 22;
    for (const fx of fixtures) {
      const root = new THREE.Group(); root.position.set(fx.x, fx.y, fx.z);
      const lensMat = new THREE.MeshBasicMaterial({ color: '#000' });
      let head = new THREE.Group(), lens;
      if (fx.type === 'bar') {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.08, 0.1), body); head.add(b);
        lens = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.05), lensMat); lens.position.z = 0.051; head.add(lens);
      } else if (fx.type === 'blinder' || fx.type === 'strobe') {
        const b = new THREE.Mesh(new THREE.BoxGeometry(fx.type === 'strobe' ? 0.55 : 0.45, 0.25, 0.18), body); head.add(b);
        lens = new THREE.Mesh(new THREE.PlaneGeometry(fx.type === 'strobe' ? 0.48 : 0.38, 0.18), lensMat); lens.position.z = 0.092; head.add(lens);
      } else {
        const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.32), body); yoke.position.y = fx.hang ? 0.22 : -0.22; root.add(yoke);
        const can = new THREE.Mesh(new THREE.CylinderGeometry(0.14, fx.type === 'wash' ? 0.17 : 0.12, 0.34, 16), body); can.rotation.x = Math.PI / 2; head.add(can);
        lens = new THREE.Mesh(new THREE.CircleGeometry(fx.type === 'wash' ? 0.16 : 0.11, 20), lensMat); lens.position.z = 0.172; head.add(lens);
      }
      root.add(head); this.scene.add(root);
      const geo = new THREE.ConeGeometry(1, len, 32, 1, true); geo.translate(0, -len / 2, 0);
      const bm = new THREE.ShaderMaterial({ vertexShader: beamVS, fragmentShader: beamFS, uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uInt: { value: 0 }, uLen: { value: len }, uHaze: { value: this.haze }, uSY: { value: 1 }, uFree: { value: 0 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const beam = new THREE.Mesh(geo, bm); beam.frustumCulled = false; this.scene.add(beam);
      const poolM = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: this.pool, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: '#000' }));
      this.scene.add(poolM);
      this.meshes.push({ fx, root, head, lens, beam, poolM, len });
    }
  }
  setHaze(h) { this.haze = h; for (const m of this.meshes) m.beam.material.uniforms.uHaze.value = h; }
  // states: [{dim, rgb, dir, zoom}]
  update(states, opts = {}) {
    const tmp = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1), NEGY = new THREE.Vector3(0, -1, 0);
    let audHit = 0;
    this.meshes.forEach((m, i) => {
      const s = states[i]; if (!s) return;
      const d = new THREE.Vector3(...s.dir).normalize();
      m.head.lookAt(tmp.copy(m.root.position).add(d));
      const col = new THREE.Color(...s.rgb);
      const I = Math.max(0, Math.min(1, s.dim));
      m.lens.material.color.copy(col).multiplyScalar(0.15 + 2.2 * I);
      const ang = beamAngle(m.fx, s.zoom) * Math.PI / 180;
      const p = m.root.position, P = [p.x, p.y, p.z], D = [d.x, d.y, d.z];
      const hit = castRoom(P, D, m.len);
      let L = hit.t; const surf = hit.kind != null;
      if (m.fx.type === 'bar') L = Math.min(L, 3.6);
      if (m.fx.type === 'blinder' || m.fx.type === 'strobe') L = Math.min(L, 5);
      L = Math.max(0.3, L);
      const rad = Math.tan(ang / 2) * L;
      m.beam.position.copy(p);
      m.beam.quaternion.setFromUnitVectors(NEGY, d);
      const wide = m.fx.type === 'bar' ? 1.5 : 1;
      m.beam.scale.set(Math.max(0.02, rad) * wide, L / m.len, Math.max(0.02, rad));
      const u = m.beam.material.uniforms;
      u.uColor.value.copy(col); u.uLen.value = m.len; u.uSY.value = L / m.len; u.uFree.value = surf && L >= hit.t - 0.01 ? 0 : 1;
      u.uInt.value = I * (m.fx.k ?? TYPE_K[m.fx.type] ?? 0.4) * this.beamGain;
      m.beam.visible = I > 0.005;
      const pm = m.poolM; pm.visible = I > 0.005 && surf && L >= hit.t - 0.01;
      if (pm.visible) {
        const n = new THREE.Vector3(...hit.n);
        pm.position.copy(p).addScaledVector(d, L).addScaledVector(n, 0.03);
        pm.quaternion.setFromUnitVectors(Z, n);
        const cos = Math.max(0.25, Math.abs(d.dot(n)));
        pm.scale.set(rad * 2.3 * wide, rad * 2.3 / cos, 1);
        pm.material.color.copy(col).multiplyScalar(I * (POOL_K[m.fx.type] ?? 0.3));
      }
      if (opts.audienceCheck && m.fx.type !== 'blinder' && I > 0.05 && (m.fx.type !== 'bar') && rayHitsAudience(P, D)) audHit = Math.max(audHit, I);
    });
    for (const a of this.audMarks || []) a.material.opacity = opts.audienceCheck ? audHit * 0.35 : 0;
    return { audHit };
  }
  render() {
    const top = (venue().room?.yMax ?? 40) - 0.2;
    for (const c of this.ceilings) c.visible = this.camera.position.y < top;
    this.controls.update(); this.composer.render();
  }
}

// 讓 aspect=srcA 的畫面以「填滿」方式貼在寬高比 dstA 的面上：回傳 UV 的 [縮放u, 縮放v, 位移u, 位移v]
function cover(dstA, srcA) {
  if (!isFinite(dstA) || dstA <= 0) return [1, 1, 0, 0];
  if (dstA > srcA) { const sv = srcA / dstA; return [1, sv, 0, (1 - sv) / 2]; }
  const su = dstA / srcA; return [su, 1, (1 - su) / 2, 0];
}
