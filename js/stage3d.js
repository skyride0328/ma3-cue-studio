// 3D 舞台預覽（three.js）：場館模型（GLB）或內建通用舞台、燈具與光束、LED 螢幕畫面
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { beamAngle } from './engine.js';
import { MOUNTS } from './library.js';
import { venue, castRoom, rayHitsAudience } from './venue.js';

// ---------- 體積光束：沿視線對圓錐做解析交集，再依煙霧散射積分 ----------
// 每個像素：算出視線穿過光錐的那一段（被場景遮住的部分用深度圖截掉），取樣累加
//   散射亮度 ∝ 光通量 / 截面積（窄光束自然比較亮）× 光型分布 × 前向散射 × 煙霧擾動
const beamVS = `
uniform vec3 uPos; uniform vec3 uDir; uniform float uTan; uniform float uR0; uniform float uL;
varying vec3 vW;
void main(){
  vec3 d = normalize(uDir);
  vec3 up = abs(d.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 U = normalize(cross(up, d)), V = cross(d, U);
  float s = (0.5 - position.y) * (uL + 0.6);
  float r = (uR0 + s * uTan) * 1.06 + 0.03;
  vW = uPos + d * s + (position.x * U + position.z * V) * r;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
}`;
const PROFILE = `
uniform float uSoft; uniform float uBF;
float profile(float x){
  float hard = (1.0 - smoothstep(0.84, 1.0, x)) * (0.82 + 0.18 * (1.0 - x * x));
  float soft = exp(-0.6931 * (x * x) / (uBF * uBF)) * (1.0 - smoothstep(0.86, 1.0, x));
  return mix(hard, soft, uSoft);
}`;
const beamFS = `
#include <packing>
uniform vec3 uPos; uniform vec3 uDir; uniform vec3 uColor; uniform float uTan; uniform float uR0; uniform float uL;
uniform float uHaze; uniform float uTime; uniform float uPhaseG; uniform float uSurf;
uniform sampler2D tDepth; uniform vec2 uRes; uniform float uNear; uniform float uFar; uniform mat4 uInvProj; uniform mat4 uCamWorld;
uniform highp sampler3D tNoise;
varying vec3 vW;
${PROFILE}
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec3 worldAt(vec2 fc){
  float z = texture2D(tDepth, fc / uRes).x;
  vec4 v = uInvProj * vec4(fc / uRes * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  return (uCamWorld * vec4(v.xyz / v.w, 1.0)).xyz;
}
void main(){
  vec3 ro = cameraPosition, rd = normalize(vW - ro), d = normalize(uDir);
  float tanA = max(uTan, 0.002), s0 = uR0 / tanA;
  vec3 w = ro - (uPos - d * s0);
  float c2 = 1.0 / (1.0 + tanA * tanA);
  float vd = dot(rd, d), wd = dot(w, d);
  float qa = vd * vd - c2, qb = 2.0 * (vd * wd - c2 * dot(rd, w)), qc = wd * wd - c2 * dot(w, w);
  float t0 = -1e6, t1 = 1e6;
  float disc = qb * qb - 4.0 * qa * qc;
  if (abs(qa) < 1e-7) {
    if (abs(qb) < 1e-9) { if (qc < 0.0) discard; }
    else { float r = -qc / qb; if (qb > 0.0) t0 = r; else t1 = r; }
  } else if (disc < 0.0) {
    if (qa < 0.0) discard;
  } else {
    float sq = sqrt(disc), r1 = (-qb - sq) / (2.0 * qa), r2 = (-qb + sq) / (2.0 * qa);
    if (r1 > r2) { float tt = r1; r1 = r2; r2 = tt; }
    if (qa < 0.0) { t0 = r1; t1 = r2; }
    else if (vd > 0.0) t0 = r2; else t1 = r1;
  }
  // 只取燈頭前方 0..L 這一段
  if (abs(vd) < 1e-6) { if (wd < s0 || wd > s0 + uL) discard; }
  else {
    float ta = (s0 - wd) / vd, tb = (s0 + uL - wd) / vd;
    t0 = max(t0, min(ta, tb)); t1 = min(t1, max(ta, tb));
  }
  // 場景遮擋
  float dz = texture2D(tDepth, gl_FragCoord.xy / uRes).x;
  float vz = perspectiveDepthToViewZ(dz, uNear, uFar);
  vec3 fwd = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  float tScene = -vz / max(1e-4, dot(rd, fwd));
  // 表面照明：深度圖還原出這個像素看到的實際表面，在光錐內就依照度打亮（舞台、人、LED 牆都會被照到）
  vec3 surf = vec3(0.0);
  if (dz < 0.99999) {
    vec2 fc = gl_FragCoord.xy;
    vec3 P0 = worldAt(fc);
    vec3 q = P0 - uPos; float s = dot(q, d);
    if (s > 0.0 && s < uL + 0.6) {
      float rr = uR0 + s * tanA, x = length(q - d * s) / rr;
      if (x < 1.0) {
        vec3 a1 = worldAt(fc + vec2(1.0, 0.0)) - P0, a2 = P0 - worldAt(fc - vec2(1.0, 0.0));
        vec3 b1 = worldAt(fc + vec2(0.0, 1.0)) - P0, b2 = P0 - worldAt(fc - vec2(0.0, 1.0));
        vec3 dx = dot(a1, a1) < dot(a2, a2) ? a1 : a2, dy = dot(b1, b1) < dot(b2, b2) ? b1 : b2;
        vec3 nrm = normalize(cross(dx, dy)); if (dot(nrm, ro - P0) < 0.0) nrm = -nrm;
        float cosI = max(0.0, dot(nrm, -normalize(q)));
        surf = uColor * uSurf * profile(x) / (rr * rr) * cosI;
      }
    }
  }
  t0 = max(t0, 0.0); t1 = min(t1, tScene);
  if (t1 <= t0) { if (dot(surf, surf) < 1e-8) discard; gl_FragColor = vec4(surf, 1.0); return; }
  float len = t1 - t0;
  // 依穿越長度決定取樣數
  float sMid = max(0.0, dot(ro + rd * (0.5 * (t0 + t1)) - uPos, d));
  float rMid = uR0 + sMid * tanA;
  int n = int(clamp(len / max(0.05, rMid * 0.35), 4.0, 14.0));
  float dt = len / float(n), j = ign(gl_FragCoord.xy + fract(uTime * 7.31) * 41.0);
  float acc = 0.0;
  for (int i = 0; i < 14; i++) {
    if (i >= n) break;
    vec3 p = ro + rd * (t0 + (float(i) + j) * dt);
    vec3 q = p - uPos; float s = max(0.0, dot(q, d));
    float rr = uR0 + s * tanA;
    float x = length(q - d * s) / rr;
    float hz = texture(tNoise, p * 0.11 + vec3(uTime * 0.013, uTime * 0.021, -uTime * 0.008)).r;
    hz = mix(1.0, hz * 2.0, 0.6);
    acc += profile(x) / (rr * rr) * hz * exp(-0.018 * s);
  }
  acc *= dt;
  // 前向散射（Henyey-Greenstein，側看 = 1）
  float g = uPhaseG, cs = dot(d, -rd);
  float ph = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cs, 1.5);
  float ph0 = (1.0 - g * g) / pow(1.0 + g * g, 1.5);
  ph = mix(1.0, ph / ph0, 0.65);
  gl_FragColor = vec4(uColor * acc * ph * uHaze + surf, 1.0);
}`;
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.08, 'rgba(255,255,255,0.85)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.22)');
  gr.addColorStop(0.6, 'rgba(255,255,255,0.05)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
// 煙霧擾動：32³ 平滑雜訊（可循環）
function noise3D() {
  const N = 32, rnd = new Float32Array(N * N * N); let seed = 7;
  for (let i = 0; i < rnd.length; i++) { seed = (seed * 16807) % 2147483647; rnd[i] = seed / 2147483647; }
  const at = (x, y, z) => rnd[((z & 31) * N + (y & 31)) * N + (x & 31)];
  const smooth = (x, y, z, f) => { // 三線性插值的 value noise
    const X = x * f, Y = y * f, Z = z * f, xi = Math.floor(X), yi = Math.floor(Y), zi = Math.floor(Z), fx = X - xi, fy = Y - yi, fz = Z - zi;
    const S = t => t * t * (3 - 2 * t), u = S(fx), v = S(fy), w = S(fz), P = N / f | 0;
    const g = (a, b, c) => at(((xi + a) % P) * f, ((yi + b) % P) * f, ((zi + c) % P) * f);
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(g(0, 0, 0), g(1, 0, 0), u), l(g(0, 1, 0), g(1, 1, 0), u), v), l(l(g(0, 0, 1), g(1, 0, 1), u), l(g(0, 1, 1), g(1, 1, 1), u), v), w);
  };
  const data = new Uint8Array(N * N * N);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = 0.55 * smooth(x, y, z, 1 / 8) + 0.3 * smooth(x, y, z, 1 / 4) + 0.15 * smooth(x, y, z, 1 / 2);
    data[(z * N + y) * N + x] = Math.max(0, Math.min(255, v * 255));
  }
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RedFormat; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}
// 沒有 MA3 光學資料時，依燈種的預設：相對亮度（Spot 100% = 1）、柔邊、光束角／Field 角比
const TYPE_PH = { beam: { lum: 0.6, soft: 0.1, bf: 0.85 }, spot: { lum: 1, soft: 0.2, bf: 0.85 }, wash: { lum: 1, soft: 0.95, bf: 0.55 },
  par: { lum: 0.35, soft: 0.85, bf: 0.6 }, bar: { lum: 0.3, soft: 0.85, bf: 0.6 }, blinder: { lum: 1.2, soft: 1, bf: 0.6 }, strobe: { lum: 1.5, soft: 1, bf: 0.6 } };
const LENS_R = { beam: 0.05, spot: 0.08, wash: 0.13, par: 0.1, bar: 0.03, blinder: 0.15, strobe: 0.2 };
export function photOf(fx) {
  const d = TYPE_PH[fx.type] || TYPE_PH.spot;
  const soft = fx.soft ?? d.soft, bf = Math.max(0.25, Math.min(1, fx.bf ?? d.bf));
  // 光型分布的面積積分（同光通量下，分布越集中中心越亮）
  let I = 0; for (let i = 0; i < 64; i++) { const x = (i + 0.5) / 64;
    const hard = (1 - ss(0.84, 1, x)) * (0.82 + 0.18 * (1 - x * x)), sf = Math.exp(-0.6931 * x * x / (bf * bf)) * (1 - ss(0.86, 1, x));
    I += (hard + (sf - hard) * soft) * 2 * x / 64; }
  return { lum: fx.lum ?? d.lum, soft, bf, norm: 1 / Math.max(0.05, I), r0: LENS_R[fx.type] ?? 0.08 };
}
const ss = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// 整體曝光（看截圖調的）：光束、落點、燈頭眩光
const GAIN = { beam: 0.075, pool: 0.15, flare: 0.03 };

export class Stage3D {
  constructor(container) {
    this.el = container;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio)); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    container.appendChild(r.domElement);
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color('#04050a'); this.scene.fog = new THREE.Fog('#04050a', 18, 42);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.1, 300);
    this.controls = new OrbitControls(this.camera, r.domElement); this.controls.enableDamping = true;
    this.haze = 0.65; this.beamGain = 1.0; this.gain = { ...GAIN };
    this.glow = glowTexture(); this.noise = noise3D(); this.t0 = performance.now();
    this.depthRT = new THREE.WebGLRenderTarget(4, 4); this.depthRT.depthTexture = new THREE.DepthTexture(4, 4); this.depthRT.depthTexture.type = THREE.UnsignedIntType;
    this.depthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.camera.layers.enable(1);
    this.venueRoot = new THREE.Group(); this.scene.add(this.venueRoot);
    this.ledMeshes = []; this.ceilings = [];
    this.ledMat = new THREE.MeshBasicMaterial({ color: '#0d1020', toneMapped: false });
    this.ledAspect = 16 / 9;
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.45, 0.55);
    this.composer.addPass(this.bloom); this.composer.addPass(new OutputPass());
    this.fixtures = []; this.meshes = [];
    this.loader = new GLTFLoader(); this.loader.setMeshoptDecoder(MeshoptDecoder); // 場館模型用 meshopt 壓縮（4.5MB→1.5MB）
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
    const v = this.renderer.getDrawingBufferSize(new THREE.Vector2()); this.depthRT.setSize(v.x, v.y); this.res = v;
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
    for (const m of this.meshes) { this.scene.remove(m.root, m.beam, m.flare); m.beam.material.dispose(); m.flare.material.dispose(); }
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
      const ph = photOf(fx);
      const bu = { uPos: { value: new THREE.Vector3() }, uDir: { value: new THREE.Vector3(0, -1, 0) }, uColor: { value: new THREE.Color(0, 0, 0) },
        uTan: { value: 0.2 }, uR0: { value: ph.r0 }, uL: { value: len }, uHaze: { value: this.haze / 0.65 }, uTime: this.timeU || (this.timeU = { value: 0 }),
        uPhaseG: { value: 0.55 }, tDepth: { value: this.depthRT.depthTexture }, uRes: this.resU || (this.resU = { value: new THREE.Vector2(1, 1) }),
        uNear: { value: this.camera.near }, uFar: { value: this.camera.far }, tNoise: { value: this.noise }, uSoft: { value: ph.soft }, uBF: { value: ph.bf },
        uSurf: { value: 1 }, uInvProj: this.invProjU || (this.invProjU = { value: new THREE.Matrix4() }), uCamWorld: this.camWorldU || (this.camWorldU = { value: new THREE.Matrix4() }) };
      const bm = new THREE.ShaderMaterial({ vertexShader: beamVS, fragmentShader: beamFS, uniforms: bu, transparent: true, depthWrite: false, depthTest: false,
        blending: THREE.AdditiveBlending, side: THREE.BackSide });
      const beam = new THREE.Mesh(this.cyl || (this.cyl = new THREE.CylinderGeometry(1, 1, 1, 28, 1, false)), bm);
      beam.frustumCulled = false; beam.layers.set(1); beam.renderOrder = 2; this.scene.add(beam);
      const flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: 0x000000, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      flare.layers.set(1); flare.renderOrder = 3; this.scene.add(flare);
      this.meshes.push({ fx, root, head, lens, beam, flare, len, ph });
    }
  }
  setHaze(h) { this.haze = h; for (const m of this.meshes) m.beam.material.uniforms.uHaze.value = h / 0.65; }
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
      const ph = m.ph, beamA = beamAngle(m.fx, s.zoom) * Math.PI / 180;
      const tanF = Math.min(2.5, Math.tan(Math.min(1.45, beamA / 2 / ph.bf))); // 光束角是 50% 處，錐體畫到 Field 角
      const p = m.root.position, P = [p.x, p.y, p.z], D = [d.x, d.y, d.z];
      const hit = castRoom(P, D, m.len);
      let L = hit.t;
      if (m.fx.type === 'bar') L = Math.min(L, 3.6);
      if (m.fx.type === 'blinder' || m.fx.type === 'strobe') L = Math.min(L, 5);
      L = Math.max(0.3, L);
      const on = I > 0.003, flux = I * ph.lum * ph.norm; // 相對光通量 × 分布集中度
      const u = m.beam.material.uniforms;
      u.uPos.value.copy(p); u.uDir.value.copy(d); u.uTan.value = tanF; u.uL.value = L;
      u.uColor.value.copy(col).multiplyScalar(flux * this.gain.beam * this.beamGain * (m.fx.type === 'bar' ? 0.6 : 1));
      m.beam.visible = on;
      u.uSurf.value = this.gain.pool / Math.max(1e-6, this.gain.beam) * (m.fx.type === 'bar' ? 1 / 0.6 : 1);
      // 燈頭眩光：朝向鏡頭的發光強度 ∝ 光通量 / 立體角
      const fl = m.flare; fl.visible = on;
      if (on) {
        const toCam = tmp.copy(this.camera.position).sub(p); const dist = toCam.length(); toCam.normalize();
        const cphi = d.dot(toCam), tphi = cphi > 0 ? Math.sqrt(Math.max(0, 1 - cphi * cphi)) / cphi : 99;
        const x = tphi / tanF;
        const prof = x < 1 ? (1 - ss(0.84, 1, x)) * (1 - ph.soft) + Math.exp(-0.6931 * x * x / (ph.bf * ph.bf)) * ph.soft : 0;
        const Icd = flux * prof / (Math.PI * tanF * tanF) * this.gain.flare + 0.03 * I * ph.lum;
        const k = Math.min(30, Icd);
        fl.position.copy(p).addScaledVector(d, 0.2);
        const sz = (0.18 + 0.22 * Math.log1p(k)) * (1 + dist * 0.015);
        fl.scale.set(sz, sz, 1);
        fl.material.color.copy(col).multiplyScalar(Math.min(4, k));
      }
      if (opts.audienceCheck && m.fx.type !== 'blinder' && I > 0.05 && (m.fx.type !== 'bar') && rayHitsAudience(P, D)) audHit = Math.max(audHit, I);
    });
    for (const a of this.audMarks || []) a.material.opacity = opts.audienceCheck ? audHit * 0.35 : 0;
    return { audHit };
  }
  render() {
    const top = (venue().room?.yMax ?? 40) - 0.2;
    for (const c of this.ceilings) c.visible = this.camera.position.y < top;
    this.controls.update();
    if (this.timeU) this.timeU.value = (performance.now() - this.t0) / 1000;
    if (this.resU && this.res) this.resU.value.copy(this.res);
    this.camera.updateMatrixWorld();
    if (this.invProjU) { this.invProjU.value.copy(this.camera.projectionMatrixInverse); this.camWorldU.value.copy(this.camera.matrixWorld); }
    // 先畫一次場景深度（給光束算遮擋），再正常畫
    const r = this.renderer, bg = this.scene.background;
    this.camera.layers.set(0); this.scene.overrideMaterial = this.depthMat; this.scene.background = null;
    r.setRenderTarget(this.depthRT); r.clear(); r.render(this.scene, this.camera); r.setRenderTarget(null);
    this.scene.overrideMaterial = null; this.scene.background = bg; this.camera.layers.enable(1);
    this.composer.render();
  }
}

// 讓 aspect=srcA 的畫面以「填滿」方式貼在寬高比 dstA 的面上：回傳 UV 的 [縮放u, 縮放v, 位移u, 位移v]
function cover(dstA, srcA) {
  if (!isFinite(dstA) || dstA <= 0) return [1, 1, 0, 0];
  if (dstA > srcA) { const sv = srcA / dstA; return [1, sv, 0, (1 - sv) / 2]; }
  const su = dstA / srcA; return [su, 1, (1 - su) / 2, 0];
}
