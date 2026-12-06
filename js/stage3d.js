// 3D 舞台預覽（three.js）
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { beamAngle } from './engine.js';
import { MOUNTS } from './library.js';

const beamVS = `
varying float vAlong; varying vec3 vN; varying vec3 vView;
void main(){
  vAlong = -position.y; // 0 在燈頭，1 在尾端（幾何已把頂點放在 -y）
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

export class Stage3D {
  constructor(container) {
    this.el = container;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(2, window.devicePixelRatio)); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    container.appendChild(r.domElement);
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color('#04050a'); this.scene.fog = new THREE.Fog('#04050a', 18, 42);
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.1, 200);
    this.controls = new OrbitControls(this.camera, r.domElement); this.controls.enableDamping = true; this.controls.target.set(0, 3, -0.5);
    this.view('audience');
    this.haze = 0.65; this.beamGain = 1.0;
    this.pool = poolTexture();
    this.buildVenue();
    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.45, 0.55);
    this.composer.addPass(this.bloom); this.composer.addPass(new OutputPass());
    this.fixtures = []; this.meshes = [];
    new ResizeObserver(() => this.resize()).observe(container); this.resize();
  }
  view(name) {
    const c = this.camera, t = this.controls.target;
    if (name === 'audience') { c.position.set(0, 2.2, 19.5); t.set(0, 5.4, -1); }
    else if (name === 'side') { c.position.set(17, 4.5, 4); t.set(0, 3, 0); }
    else if (name === 'top') { c.position.set(0, 20, 6); t.set(0, 0, 0.5); }
    else if (name === 'stage') { c.position.set(-5, 1.7, 3.5); t.set(2, 4, 10); }
    this.controls.update();
  }
  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return;
    this.renderer.setSize(w, h); this.composer.setSize(w, h); this.bloom.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }
  buildVenue() {
    const S = this.scene;
    S.add(new THREE.AmbientLight('#8090b0', 0.25));
    const mat = (c, r = 0.9, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
    // 舞台
    const stage = new THREE.Mesh(new THREE.BoxGeometry(14, 1, 9), mat('#15161c', 0.6)); stage.position.set(0, -0.5, -0.3); S.add(stage);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(14, 0.04, 0.06), new THREE.MeshBasicMaterial({ color: '#2a2f3d' })); edge.position.set(0, 0.01, 4.17); S.add(edge);
    // 觀眾區
    const aud = new THREE.Mesh(new THREE.PlaneGeometry(26, 14), mat('#0b0c10')); aud.rotation.x = -Math.PI / 2; aud.position.set(0, -1, 11.5); S.add(aud);
    this.audMark = new THREE.Mesh(new THREE.PlaneGeometry(24, 11), new THREE.MeshBasicMaterial({ color: '#ff2040', transparent: true, opacity: 0, depthWrite: false }));
    this.audMark.rotation.x = -Math.PI / 2; this.audMark.position.set(0, -0.98, 11); S.add(this.audMark);
    const heads = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.2, 0.5, 4, 8), mat('#1b1d24'), 130); let k = 0;
    for (let row = 0; row < 10; row++) for (let i = 0; i < 13; i++) { const m = new THREE.Matrix4(); m.setPosition(-7.2 + i * 1.2 + (row % 2) * 0.6, -0.45 + row * 0.06, 6.2 + row * 1.0); heads.setMatrixAt(k++, m); }
    S.add(heads);
    // 背牆與 LED
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(16, 10), mat('#101116', 1)); wall.position.set(0, 4.5, -4.75); S.add(wall);
    this.led = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 4.05), new THREE.MeshBasicMaterial({ color: '#0d1020' })); this.led.position.set(0, 3.4, -4.7); S.add(this.led);
    // 吊桿
    const truss = new THREE.MeshStandardMaterial({ color: '#3a3d46', metalness: 0.7, roughness: 0.4 });
    for (const key of ['back', 'mid', 'front']) { const m = MOUNTS[key]; const t = new THREE.Mesh(new THREE.BoxGeometry(m.width + 1.4, 0.3, 0.3), truss); t.position.set(0, m.y + 0.32, m.z); S.add(t); }
    for (const x of [-7, 7]) { const t = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.5, 0.3), truss); t.position.set(x, 3.25, 0.5); S.add(t); }
    // 演出者剪影
    const body = mat('#2a2c33', 0.8);
    for (const [x, z] of [[0, 2.4], [-3, 1], [3, 1], [-1.6, -1.5], [1.6, -1.5]]) { const p = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 1.1, 4, 8), body); p.position.set(x, 0.8, z); S.add(p); }
  }
  setLedWall(on) { this.led.visible = !!on; }
  setFixtures(fixtures) {
    for (const m of this.meshes) { this.scene.remove(m.root); this.scene.remove(m.beam); this.scene.remove(m.poolM); }
    this.fixtures = fixtures; this.meshes = [];
    const body = new THREE.MeshStandardMaterial({ color: '#22242b', metalness: 0.5, roughness: 0.5 });
    for (const fx of fixtures) {
      const root = new THREE.Group(); root.position.set(fx.x, fx.y, fx.z);
      const lensMat = new THREE.MeshBasicMaterial({ color: '#000' });
      let head = new THREE.Group(), lens;
      if (fx.type === 'bar') {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.08, 0.1), body); head.add(b);
        lens = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.05), lensMat); lens.position.z = 0.051; lens.rotation.x = 0; head.add(lens);
      } else if (fx.type === 'blinder' || fx.type === 'strobe') {
        const b = new THREE.Mesh(new THREE.BoxGeometry(fx.type === 'strobe' ? 0.55 : 0.45, 0.25, 0.18), body); head.add(b);
        lens = new THREE.Mesh(new THREE.PlaneGeometry(fx.type === 'strobe' ? 0.48 : 0.38, 0.18), lensMat); lens.position.z = 0.092; head.add(lens);
      } else {
        const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.32), body); yoke.position.y = fx.hang ? 0.22 : -0.22; root.add(yoke);
        const can = new THREE.Mesh(new THREE.CylinderGeometry(0.14, fx.type === 'wash' ? 0.17 : 0.12, 0.34, 16), body); can.rotation.x = Math.PI / 2; head.add(can);
        lens = new THREE.Mesh(new THREE.CircleGeometry(fx.type === 'wash' ? 0.16 : 0.11, 20), lensMat); lens.position.z = 0.172; head.add(lens);
      }
      root.add(head); this.scene.add(root);
      // 光束（錐體尖端在原點、沿 -y）
      const len = 22;
      const geo = new THREE.ConeGeometry(1, len, 32, 1, true); geo.translate(0, -len / 2, 0); // 尖端在原點、往 -y 延伸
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
    const tmp = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let audHit = 0, ledCol = [0, 0, 0], ledN = 0;
    this.meshes.forEach((m, i) => {
      const s = states[i]; if (!s) return;
      const d = new THREE.Vector3(...s.dir).normalize();
      // 燈頭朝向
      m.head.lookAt(tmp.copy(m.root.position).add(d));
      m.head.position.set(0, 0, 0);
      const col = new THREE.Color(...s.rgb);
      const I = Math.max(0, Math.min(1, s.dim));
      m.lens.material.color.copy(col).multiplyScalar(0.15 + 2.2 * I);
      // 光束
      const ang = beamAngle(m.fx, s.zoom) * Math.PI / 180;
      // 求光束長度（碰到地面/背牆/側面就停）
      let L = m.len; const p = m.root.position;
      if (d.y < -1e-3) L = Math.min(L, (0 - p.y) / d.y);
      if (d.z < -1e-3) L = Math.min(L, (-4.7 - p.z) / d.z);
      if (p.z + d.z * L > 4.2 && d.y < 0) L = Math.min(L, (-1 - p.y) / d.y);
      const surf = L < m.len - 0.01;
      if (m.fx.type === 'bar') L = Math.min(L, 3.6);
      if (m.fx.type === 'blinder' || m.fx.type === 'strobe') L = Math.min(L, 5);
      L = Math.max(0.3, L);
      const rad = Math.tan(ang / 2) * L;
      m.beam.position.copy(p);
      m.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), d);
      const wide = m.fx.type === 'bar' ? 1.5 : 1;
      m.beam.scale.set(Math.max(0.02, rad) * wide, L / m.len, Math.max(0.02, rad));
      const u = m.beam.material.uniforms;
      u.uColor.value.copy(col); u.uLen.value = m.len; u.uSY.value = L / m.len; u.uFree.value = surf ? 0 : 1;
      const typeK = { beam: 1.5, spot: 0.65, wash: 0.11, par: 0.16, bar: 0.32, blinder: 0.35, strobe: 0.4 }[m.fx.type] ?? 0.4;
      u.uInt.value = I * typeK * this.beamGain;
      m.beam.visible = I > 0.005;
      // 落點光斑
      const hit = tmp.copy(p).addScaledVector(d, L);
      const pm = m.poolM; pm.visible = I > 0.005 && surf;
      if (pm.visible) {
        pm.position.copy(hit);
        let n;
        if (Math.abs(hit.y) < 0.05 || hit.y < -0.9) { n = up; pm.position.y += 0.02; }
        else if (hit.z < -4.6) { n = new THREE.Vector3(0, 0, 1); pm.position.z += 0.03; }
        else n = d.clone().negate();
        pm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        const cos = Math.max(0.25, Math.abs(d.dot(n)));
        pm.scale.set(rad * 2.3 * wide, rad * 2.3 / cos, 1);
        pm.material.color.copy(col).multiplyScalar(I * ({ wash: 0.13, bar: 0.45, beam: 0.8, spot: 0.4, par: 0.2 }[m.fx.type] ?? 0.3));
        if (hit.z > 4.8 && m.fx.type !== 'blinder') audHit = Math.max(audHit, I);
        if (hit.z < -4.6 && Math.abs(hit.x) < 3.6 && hit.y > 1.3 && hit.y < 5.5) { ledN++; }
      }
      if (opts.audienceCheck && m.fx.type !== 'blinder' && I > 0.05 && d.z > 0.3 && d.y > -0.05) audHit = Math.max(audHit, I * 0.6);
    });
    this.audMark.material.opacity = opts.audienceCheck ? audHit * 0.35 : 0;
    if (opts.ledColor) this.led.material.color.setRGB(...opts.ledColor);
    return { audHit };
  }
  render() { this.controls.update(); this.composer.render(); }
}
