// 匯出：MA3 外掛（XML + Lua，在控台裡建立 Sequence）、Cue 表 CSV
import { colorById, EFFECTS, FIXTURE_TYPES, POSITIONS } from './library.js';
import { isMaKey, maKeyNo } from './ma3.js';
import { posInfo } from './engine.js';
import { compile, isMover } from './engine.js';

const A = n => `Attribute "${n}"`;
const RGB = ['ColorRGB_R', 'ColorRGB_G', 'ColorRGB_B'];
const mmss = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const clean = s => String(s || '').replace(/["\\\n\r]/g, ' ').slice(0, 60);

function colorCmds(project, id) {
  const m = project.mapping?.colors?.[id];
  if (m && /^\d+\.\d+$/.test(m.trim())) return [`At Preset ${m.trim()}`];
  const c = colorById(id); return RGB.map((a, i) => `${A(a)} At ${c.rgb[i]}`);
}

// 燈組 → MA3 選燈指令：「5」＝Group 5；「Fixture 1 Thru 17」「Group 12」原樣使用
export function selCmd(g) {
  const v = String(g.sel ?? g.ma ?? '').trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return `Group ${v}`;
  if (/^(Group|Fixture)\s+[\d\s.+\-Thruthru]+$/i.test(v)) return v.replace(/^group/i, 'Group').replace(/^fixture/i, 'Fixture').replace(/\bthru\b/gi, 'Thru');
  return null;
}
// 回傳 { cues:[{no,name,t,fade,trig,tt,cmds}], notes:[] }
export function buildMA3(project) {
  const compiled = compile(project);
  const { rig, song } = project;
  const ex = project.export || {};
  const notes = new Set();
  const bpm = song.bpm || 120;
  const prevPosFx = {};
  const cues = compiled.cues.map((c, idx) => {
    const cmds = [];
    for (const g of rig) {
      const s = c.st[g.id]; if (!s) continue;
      const T = FIXTURE_TYPES[g.type] || {};
      const sel = selCmd(g);
      if (!sel) { notes.add(`「${g.name}」沒有填 MA3 選燈（Group 編號或 Fixture 號碼），不會寫進 Sequence`); continue; }
      cmds.push('ClearSelection', sel, `At ${Math.round(s.dim)}`);
      if (s.dimFade != null) cmds.push(`${A('Dimmer')} At Fade ${s.dimFade}`);
      if (T.mover && s.pos) {
        const p = isMaKey(s.pos) ? maKeyNo(s.pos) : project.mapping?.positions?.[s.pos];
        if (p && /^\d+\.\d+$/.test(p.trim())) {
          cmds.push(`At Preset ${p.trim()}`);
          if (s.posFade != null) cmds.push(`${A('Pan')} At Fade ${s.posFade}`, `${A('Tilt')} At Fade ${s.posFade}`);
        } else notes.add(`位置「${posInfo(s.pos).name}」沒有對應 MA3 Position Preset，匯出時不會寫位置（請到「燈具與對應」填）`);
      }
      if (T.color) cmds.push(...colorCmds(project, s.color));
      if (T.zoom && s.zoom != null) cmds.push(`${A('Zoom')} At Absolute Percent ${Math.round(s.zoom)}`);
      // 效果
      const fx = s.dim > 0 ? s.fx : null;
      const kind = fx ? EFFECTS[fx.type]?.kind : null;
      if (prevPosFx[g.id] && kind !== 'pos' && T.mover) cmds.push(`${A('Pan')} At Relative 0`, `${A('Tilt')} At Relative 0`);
      prevPosFx[g.id] = kind === 'pos';
      if (fx && kind) {
        const speed = +(bpm / (fx.rate || 4)).toFixed(2);
        const size = (fx.size ?? 50) / 100;
        const mapped = project.mapping?.effects?.[fx.type];
        const attrs = kind === 'dim' ? ['Dimmer'] : kind === 'pos' ? ['Pan', 'Tilt'] : RGB;
        if (mapped && /^\d+\.\d+$/.test(mapped.trim())) {
          cmds.push(`At Preset ${mapped.trim()}`);
          if (kind === 'dim') cmds.push(`At ${Math.round(s.dim)}`);
        } else if (kind === 'dim') {
          const lo = fx.type === 'breath' ? Math.round(s.dim * (1 - size)) : 0;
          cmds.push('Step 2', `${A('Dimmer')} At ${lo}`);
          if (fx.type === 'strobe') cmds.push('Step 1', `${A('Dimmer')} At Transition 0`, `${A('Dimmer')} At Width 25`, 'Step 2', `${A('Dimmer')} At Transition 0`);
          if (fx.type === 'pulse') cmds.push('Step 1', `${A('Dimmer')} At Transition 0`);
          cmds.push('Step 1');
        } else if (kind === 'pos') {
          if (!T.mover) { cmds.push(); }
          else {
            const steps = fx.type === 'circle' ? [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([a, b]) => [a * 35 * size, b * 35 * size])
              : fx.type === 'panSway' ? [[45 * size, 0], [-45 * size, 0]] : [[0, 30 * size], [0, -30 * size]];
            steps.forEach(([p, t], i) => cmds.push(`Step ${i + 1}`, `${A('Pan')} At Relative ${p.toFixed(1)}`, `${A('Tilt')} At Relative ${t.toFixed(1)}`));
            cmds.push('Step 1');
          }
        } else if (kind === 'color') {
          const list = fx.type === 'colorSwap' ? [s.color, s.color2] : ['red', 'amber', 'green', 'cyan', 'blue', 'magenta'];
          list.forEach((cid, i) => { if (i === 0 && fx.type === 'colorSwap') return; cmds.push(`Step ${i + 1}`, ...colorCmds(project, cid)); });
          cmds.push('Step 1');
          if (project.mapping?.colors?.[list[0]]) notes.add('顏色效果用 Color Preset 時，速度只會套在 RGB 屬性上；色輪燈具建議在「效果對應」改用你自己的效果 Preset');
        }
        if (kind !== 'pos' || T.mover) {
          for (const a of attrs) cmds.push(`${A(a)} At Speed ${speed}`);
          if (fx.phase && fx.phase !== 'sync') cmds.push(`#PHASE ${fx.phase} ${attrs.join(' ')}`);
        }
      }
    }
    const prev = compiled.cues[idx - 1];
    const trig = ex.trig === 'time' && idx > 0 ? 'Time' : 'Go';
    return { no: c.no, name: clean(c.kind === 'main' || c.kind === 'end' ? `${c.name} ${mmss(c.t)}` : c.name), t: c.t, fade: c.fade, trig, tt: prev ? +(c.t - prev.t).toFixed(2) : 0, cmds, kind: c.kind };
  });
  return { cues, notes: [...notes], compiled };
}

const luaStr = s => JSON.stringify(String(s));

export function pluginFiles(project) {
  const ex = project.export || {};
  const seq = ex.seq || 101, name = clean(ex.name || project.song?.name || 'Song');
  const base = `CueStudio_S${seq}`;
  const { cues, notes } = buildMA3(project);
  const body = cues.map(c => `  {no=${luaStr(c.no)}, name=${luaStr(c.name)}, fade=${c.fade}, trig=${luaStr(c.trig)}, tt=${c.tt}, cmds={\n${c.cmds.map(x => '    ' + luaStr(x)).join(',\n')}\n  }}`).join(',\n');
  const lua = `-- ${name}
-- 由「MA3 燈 Cue 工作台」產生 ${new Date().toLocaleString('zh-TW')}
-- 執行後會在 Sequence ${seq} 建立 ${cues.length} 個 Cue（會先詢問）
local SEQ = ${seq}
local SEQ_NAME = ${luaStr(name)}
local REPLACE = ${ex.replace === false ? 'false' : 'true'}
local CUES = {
${body}
}

local function setPhases(mode, attrs)
  local list = {}
  local idx = SelectionFirst()
  while idx do list[#list + 1] = idx; idx = SelectionNext(idx) end
  local n = #list
  for i, sf in ipairs(list) do
    local p = 0
    if mode == "flow" then p = (i - 1) / n * 360
    elseif mode == "mirror" then local c = (n + 1) / 2; p = math.abs(i - c) / math.max(1, c - 1) * 180
    elseif mode == "odd" then p = ((i - 1) % 2) * 180 end
    for _, a in ipairs(attrs) do
      local ok, ai = pcall(GetAttributeIndex, a)
      if ok and ai then
        local ok2, ui = pcall(GetUIChannelIndex, sf, ai)
        if ok2 and ui then pcall(SetProgPhaser, ui, {phase = p}) end
      end
    end
  end
end

local function run(cmd)
  if cmd:sub(1, 7) == "#PHASE " then
    local mode, rest = cmd:match("^#PHASE (%S+) (.+)$")
    local attrs = {}
    for a in rest:gmatch("%S+") do attrs[#attrs + 1] = a end
    setPhases(mode, attrs)
  else
    Cmd(cmd)
  end
end

local function findSeq()
  for _, s in ipairs(DataPool().Sequences:Children()) do
    if tonumber(s.no) == SEQ then return s end
  end
end

return function()
  local exists = findSeq() ~= nil
  local msg = "Build Sequence " .. SEQ .. " with " .. #CUES .. " cues."
  if exists then msg = msg .. "\\nSequence " .. SEQ .. " already exists and will be " .. (REPLACE and "DELETED and rebuilt." or "overwritten cue by cue.") end
  if not Confirm("MA3 Cue Studio", msg) then return end
  local pr
  pcall(function() pr = StartProgress("MA3 Cue Studio") ; SetProgressRange(pr, 1, #CUES) end)
  Cmd("ClearAll")
  if exists and REPLACE then Cmd("Delete Sequence " .. SEQ .. " /NoConfirm") end
  for i, c in ipairs(CUES) do
    Cmd("ClearAll")
    for _, x in ipairs(c.cmds) do run(x) end
    Cmd(string.format("Store Sequence %d Cue %s /Overwrite", SEQ, c.no))
    Cmd(string.format('Label Sequence %d Cue %s "%s"', SEQ, c.no, c.name))
    if pr then pcall(SetProgress, pr, i) end
  end
  Cmd("ClearAll")
  Cmd(string.format('Label Sequence %d "%s"', SEQ, SEQ_NAME))
  -- Cue 時間與觸發方式
  local s = findSeq()
  if s then
    pcall(function() s:Set("Tracking", "Yes") end)
    local byno = {}
    for _, q in ipairs(s:Children()) do if q.no then byno[tonumber(q.no)] = q end end
    for _, c in ipairs(CUES) do
      local q = byno[math.floor(tonumber(c.no) * 1000 + 0.5)]
      if q then
        pcall(function() q:Set("TrigType", c.trig) end)
        if c.trig == "Time" then pcall(function() q:Set("TrigTime", tostring(c.tt)) end) end
        local p = q:Children()[1]
        if p then
          pcall(function() p:Set("CueInFade", tostring(c.fade)) end)
          pcall(function() p:Set("CueOutFade", tostring(c.fade)) end)
        end
      end
    end
  end
  if pr then pcall(StopProgress, pr) end
  Echo("MA3 Cue Studio: Sequence " .. SEQ .. " done (" .. #CUES .. " cues)")
end
`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GMA3 DataVersion="2.4.2.2">
    <Plugin Name="${base}" Version="1.0.0.0" Path="">
        <ComponentLua Name="${base}" FileName="${base}.lua" />
    </Plugin>
</GMA3>
`;
  const readme = `MA3 燈 Cue 工作台 — 匯入說明
歌曲：${name}
Sequence：${seq}（${cues.length} 個 Cue，觸發方式：${ex.trig === 'time' ? '依歌曲時間自動跑（Cue 1 手動 Go）' : '每個 Cue 手動 Go'}）

1. 把 ${base}.xml 和 ${base}.lua 兩個檔案一起放到：
   Mac onPC：~/MALightingTechnology/gma3_library/datapools/plugins/
   Windows onPC：C:\\ProgramData\\MALightingTechnology\\gma3_library\\datapools\\plugins\\
   控台：用 USB 隨身碟，放在 隨身碟/grandMA3/gma3_library/datapools/plugins/
2. 在 MA3 打開 Plugin 池 → 選一個空格 → Edit → Import → 選 ${base}（USB 的話先切到隨身碟）
   或在命令列打：Import Plugin Library "${base}.xml" At Plugin 99
3. 點一下那個 Plugin 執行，按 OK 確認，就會在 Sequence ${seq} 建好所有 Cue。
4. 執行前請先確認 show 裡有這些燈（Group／Fixture 號碼）：
${project.rig.map(g => `   ${selCmd(g) || '（未填）'}  ${g.name}（${FIXTURE_TYPES[g.type]?.name || g.type}）`).join('\n')}

注意事項：
${notes.length ? notes.map(n => ' - ' + n).join('\n') : ' - 無'}
 - 顏色沒有對應 Preset 時，會直接下 ColorRGB_R/G/B（RGB 混色燈有效；只有色輪的燈請在工具裡填 Color Preset 編號）。
 - 效果（Phaser）是工具自動建的近似版本，速度依歌曲 BPM 換算；相位分布用 Lua 逐台設定。
 - Sequence 已存在時會先刪掉再重建（可在匯出設定改成逐個覆蓋）。執行前建議先存檔。
`;
  return { base, lua, xml, readme, cues, notes };
}

export function cueSheetCSV(project) {
  const { cues } = buildMA3(project);
  const head = ['Cue', '名稱', '時間', '淡入(秒)', '觸發', '等待(秒)'];
  const rows = cues.map(c => [c.no, c.name, mmss(c.t), c.fade, c.trig, c.tt]);
  return '\ufeff' + [head, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
}
