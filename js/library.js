// 燈具類型、顏色、位置、效果、段落類型的資料庫

export const FIXTURE_TYPES = {
  spot:    { name: 'Spot 圖案燈',   mover: true,  beam: [8, 30], color: true,  zoom: true,  icon: '◉' },
  beam:    { name: 'Beam 光束燈',   mover: true,  beam: [2, 6],  color: true,  zoom: true,  icon: '│' },
  wash:    { name: 'Wash 染色燈',   mover: true,  beam: [14, 45], color: true, zoom: true,  icon: '◐' },
  par:     { name: 'LED Par 燈',    mover: false, beam: [25, 25], color: true, zoom: false, icon: '●' },
  bar:     { name: 'LED 條燈',      mover: false, beam: [30, 30], color: true, zoom: false, icon: '▬' },
  blinder: { name: 'Blinder 觀眾燈', mover: false, beam: [60, 60], color: false, zoom: false, icon: '▦' },
  strobe:  { name: 'Strobe 頻閃燈', mover: false, beam: [90, 90], color: false, zoom: false, icon: '✶' },
};

export const MOUNTS = {
  back:  { name: '後排吊桿', y: 6.2, z: -3.4, width: 10, hang: true },
  mid:   { name: '中排吊桿', y: 6.6, z: 0.2,  width: 10, hang: true },
  front: { name: '前排吊桿', y: 7.0, z: 4.6,  width: 11, hang: true },
  floor: { name: '舞台後方地面', y: 0.25, z: -3.0, width: 9, hang: false },
  wall:  { name: '背牆下緣（洗牆）', y: 0.15, z: -4.2, width: 11, hang: false },
  side:  { name: '兩側燈架', y: 3.2, z: 0.5, width: 13, hang: false, side: true },
  edge:  { name: '舞台前緣', y: 0.2, z: 3.8, width: 10, hang: false },
};

// 預設燈具（使用者可改）
export const DEFAULT_RIG = [
  { id: 'g1', name: '後排 Spot', type: 'spot', count: 8, mount: 'back', ma: 1 },
  { id: 'g2', name: '中排 Beam', type: 'beam', count: 8, mount: 'mid', ma: 2 },
  { id: 'g3', name: '地排 Beam', type: 'beam', count: 6, mount: 'floor', ma: 3 },
  { id: 'g4', name: '面光 Wash', type: 'wash', count: 8, mount: 'front', ma: 4 },
  { id: 'g5', name: '背牆洗牆條燈', type: 'bar', count: 10, mount: 'wall', ma: 5 },
  { id: 'g6', name: '觀眾 Blinder', type: 'blinder', count: 4, mount: 'edge', ma: 6 },
  { id: 'g7', name: '頻閃 Strobe', type: 'strobe', count: 4, mount: 'back', ma: 7 },
];

export const COLORS = [
  { id: 'white',  name: '白',     hex: '#ffffff', rgb: [100, 100, 100] },
  { id: 'warm',   name: '暖白',   hex: '#ffd9a8', rgb: [100, 80, 55] },
  { id: 'amber',  name: '琥珀',   hex: '#ffa020', rgb: [100, 55, 0] },
  { id: 'red',    name: '紅',     hex: '#ff1a1a', rgb: [100, 0, 0] },
  { id: 'magenta',name: '洋紅',   hex: '#ff1fb4', rgb: [100, 0, 70] },
  { id: 'pink',   name: '粉',     hex: '#ff8fc8', rgb: [100, 45, 75] },
  { id: 'violet', name: '紫',     hex: '#9a3bff', rgb: [60, 0, 100] },
  { id: 'lavender', name: '薰衣草', hex: '#b9a6ff', rgb: [70, 60, 100] },
  { id: 'blue',   name: '藍',     hex: '#2257ff', rgb: [0, 25, 100] },
  { id: 'congo',  name: '深藍',   hex: '#2a12c8', rgb: [15, 0, 85] },
  { id: 'cyan',   name: '青',     hex: '#19e0ff', rgb: [0, 90, 100] },
  { id: 'green',  name: '綠',     hex: '#22e05a', rgb: [0, 100, 20] },
];
export const colorById = id => COLORS.find(c => c.id === id) || COLORS[0];

// 位置：回傳光束方向（x 右、y 上、z 往觀眾）。F＝場館舞台範圍（floorY 舞台面高、zFront 台口、zBack 舞台後緣、zCenter 表演中心、halfW 半寬、wallZ 背牆、skyY 空中高度）
// fx: { x, y, z, i, n, hang }
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(a => a / l); };
const toward = (fx, t) => norm([t[0] - fx.x, t[1] - fx.y, t[2] - fx.z]);
const u = fx => fx.n > 1 ? fx.i / (fx.n - 1) - 0.5 : 0; // -0.5..0.5
const cl = (v, a, b) => Math.max(a, Math.min(b, v));
export const POSITIONS = {
  down:       { name: '垂直往下',   hint: '每台燈正下方', for: 'hang', dir: (fx, F) => toward(fx, [fx.x, F.floorY, fx.z]) },
  center:     { name: '集中中央',   hint: '全部打舞台中心', for: 'hang', dir: (fx, F) => toward(fx, [0, F.floorY, F.zCenter]) },
  front:      { name: '集中前區',   hint: '主唱／講台位置', for: 'hang', dir: (fx, F) => toward(fx, [0, F.floorY, F.zFront - 1.6]) },
  fanDown:    { name: '舞台扇形',   hint: '往下向外打開', for: 'hang', dir: (fx, F) => toward(fx, [cl(fx.x * 1.7, -F.halfW * 0.9, F.halfW * 0.9), F.floorY, cl(fx.z + 1.2, F.zBack + 0.5, F.zFront - 0.5)]) },
  crossDown:  { name: '舞台交叉',   hint: '左右對打成 X', for: 'hang', dir: (fx, F) => toward(fx, [cl(-fx.x * 0.9, -F.halfW * 0.9, F.halfW * 0.9), F.floorY, F.zCenter + 0.5]) },
  stageEdge:  { name: '舞台前緣',   hint: '不超過台口', for: 'hang', dir: (fx, F) => toward(fx, [cl(fx.x * 0.85, -F.halfW * 0.9, F.halfW * 0.9), F.floorY, F.zFront - 0.8]) },
  backWall:   { name: '打背牆',     hint: '背景畫面', for: 'any', dir: (fx, F) => toward(fx, [fx.x * 1.05, F.floorY + 3.2, F.wallZ + 0.2]) },
  skyStraight:{ name: '天空直上',   hint: '平行往上', for: 'any', air: true, dir: () => norm([0, 1, -0.12]) },
  skyFan:     { name: '天空扇形',   hint: '往上散開', for: 'any', air: true, dir: fx => norm([u(fx) * 1.3, 1, -0.25]) },
  skyCross:   { name: '天空交叉',   hint: '往上對打 X', for: 'any', air: true, dir: fx => norm([-u(fx) * 1.2, 1, -0.2]) },
  skyBack:    { name: '天空往後倒', hint: '往後牆上方', for: 'any', air: true, dir: fx => norm([u(fx) * 0.6, 1, -0.9]) },
  focusHigh:  { name: '聚焦高點',   hint: '光束在空中交會', for: 'any', air: true, dir: (fx, F) => toward(fx, [0, F.floorY + F.skyY, F.zCenter - 2]) },
  airCross:   { name: '空中橫切',   hint: '橫越舞台上空', for: 'any', air: true, dir: (fx, F) => toward(fx, [-Math.sign(fx.x || 1) * F.halfW * 0.8, Math.max(F.floorY + 4.5, fx.y - 1.2), cl(fx.z + 1.5, F.zBack, F.zFront)]) },
};
export const DEFAULT_POS = { hang: 'center', floor: 'skyFan' };

// 效果（dimmer / position / color）
export const EFFECTS = {
  none:       { name: '無效果', kind: null },
  breath:     { name: '呼吸', kind: 'dim', hint: '整組一起緩慢明暗', wave: 'sine' },
  chase:      { name: '追逐', kind: 'dim', hint: '一台接一台亮', wave: 'pulse', defPhase: 'flow' },
  pulse:      { name: '跟拍脈衝', kind: 'dim', hint: '每拍一閃再衰減', wave: 'decay' },
  strobe:     { name: '頻閃', kind: 'dim', hint: '快速明暗切換', wave: 'square' },
  circle:     { name: '畫圓', kind: 'pos', hint: 'Pan/Tilt 繞圈', wave: 'circle' },
  panSway:    { name: '左右擺', kind: 'pos', hint: 'Pan 擺動', wave: 'sine' },
  tiltSway:   { name: '上下擺', kind: 'pos', hint: 'Tilt 擺動', wave: 'sine' },
  colorSwap:  { name: '雙色交替', kind: 'color', hint: '兩個顏色輪流', wave: 'square' },
  rainbow:    { name: '彩虹流動', kind: 'color', hint: '多色依序流動', wave: 'ramp', defPhase: 'flow' },
};
export const RATES = [ // 每循環拍數
  { id: 8, name: '8 拍' }, { id: 4, name: '4 拍' }, { id: 2, name: '2 拍' }, { id: 1, name: '1 拍' }, { id: 0.5, name: '半拍' },
];
export const PHASES = {
  sync:   { name: '同步',   hint: '全部一起' },
  flow:   { name: '流動 →', hint: '左到右依序' },
  mirror: { name: '對稱',   hint: '中間往兩側' },
  odd:    { name: '奇偶',   hint: '單雙交錯' },
};

export const SECTION_TYPES = ['前奏', '主歌', '導歌', '副歌', '副歌（高潮）', '間奏', '橋段', '尾奏', '安靜段', '其他'];
export const TYPE_COLORS = { '前奏': '#5b6b8a', '主歌': '#3f7fbf', '導歌': '#8a6fd1', '副歌': '#e0604a', '副歌（高潮）': '#ff3b5c', '間奏': '#3aa58a', '橋段': '#d1a23f', '尾奏': '#6b5b8a', '安靜段': '#56606e', '其他': '#777' };

// 硬規則門檻
export const RULES = {
  maxDarkStart: 2.0,    // 開頭全暗不可超過（秒）
  minLevel: 0.25,       // 段落最低總亮度（相對）
  maxColorsPerSection: 3,
};
