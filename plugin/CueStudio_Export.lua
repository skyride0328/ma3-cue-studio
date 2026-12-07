-- MA3 燈 Cue 工作台：匯出燈位＋燈型運動參數＋所有 Position Preset 的 Pan/Tilt（只讀取，不會改 show）
-- 產生 MA3_CueStudio_Export.txt：
--   第 1 段：燈位表（FID、名稱、燈型、X/Y/Z、RotX/Y/Z、Mode、Pan/Tilt Offset、3D 反轉、運動鏈代號）
--   #KIN   ：每個燈型的 Pan／Tilt 軸幾何（網頁用它算出光束方向，跟 MA3 3D 一樣）
--   #PRESET／#PV：Position Preset 編號、名稱、每台燈的 Pan/Tilt 實際角度
--   #PHOT  ：每個燈型＋模式的光學資料（3D 光束總亮度、光束角、Field 角、型式、色溫、Zoom 範圍、Dimmer 上限）
return function()
  local function num(x) x = tonumber(x); return x or 0 end
  local function g(o, k) local ok, v = pcall(function() return o:Get(k) end); if ok and v ~= nil then return tostring(v) end; return '' end
  local function gd(o, k) local ok, v = pcall(function() return o:Get(k, Enums.Roles.Display) end); if ok and v ~= nil then return tostring(v) end; return '' end
  local function f6(x) return string.format('%.6f', x) end
  local function clean(s) return (tostring(s or ''):gsub('[\t\r\n]', ' ')) end

  -- 輸出資料夾
  local dir = CS_OUT_DIR
  if not dir then
    for _, t in ipairs({ 'UserPlugins', 'Library', 'Temp' }) do
      local ok, p = pcall(function() return GetPath(Enums.PathType[t]) end)
      if ok and p and p ~= '' then dir = p break end
    end
  end
  if not dir then local h = os.getenv('HOME'); if h then dir = h .. '/MALightingTechnology/gma3_library/datapools/plugins' end end
  if not dir then ErrPrintf('CueStudio: 找不到可寫入的資料夾') return end
  dir = dir:gsub('/$', '')

  -- 3×3 矩陣（MA3 旋轉順序 R = Rz·Ry·Rx，角度）
  local function R(rx, ry, rz)
    local a, b, c = math.rad(rx), math.rad(ry), math.rad(rz)
    local ca, sa, cb, sb, cc, sc = math.cos(a), math.sin(a), math.cos(b), math.sin(b), math.cos(c), math.sin(c)
    return { cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa,
             sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa,
             -sb, cb * sa, cb * ca }
  end
  local function mm(A, B)
    local C = {}
    for i = 0, 2 do for j = 0, 2 do C[i * 3 + j + 1] = A[i * 3 + 1] * B[j + 1] + A[i * 3 + 2] * B[j + 4] + A[i * 3 + 3] * B[j + 7] end end
    return C
  end
  local function mv(A, v) return { A[1] * v[1] + A[2] * v[2] + A[3] * v[3], A[4] * v[1] + A[5] * v[2] + A[6] * v[3], A[7] * v[1] + A[8] * v[2] + A[9] * v[3] } end
  local I = { 1, 0, 0, 0, 1, 0, 0, 0, 1 }
  -- 一串節點的靜態轉換合成 (Rot, Trans)
  local function compose(nodes)
    local Rm, t = I, { 0, 0, 0 }
    for _, n in ipairs(nodes) do
      local p = mv(Rm, { num(g(n, 'PosX')), num(g(n, 'PosY')), num(g(n, 'PosZ')) })
      t = { t[1] + p[1], t[2] + p[2], t[3] + p[3] }
      Rm = mm(Rm, R(num(g(n, 'RotX')), num(g(n, 'RotY')), num(g(n, 'RotZ'))))
    end
    return Rm, t
  end
  local function isGeo(o) local c = tostring(o:GetClass()); return c:find('Geometr') or c == 'Axis' or c:find('Beam') or c:find('Reference') end
  -- 找名稱相符的節點，回傳從根到它的路徑
  local function findPath(root, name, path)
    for _, c in ipairs(root:Children()) do
      if isGeo(c) then
        path[#path + 1] = c
        if tostring(c.name) == name then return true end
        if findPath(c, name, path) then return true end
        path[#path] = nil
      end
    end
    return false
  end
  local function findBeam(root, path)
    for _, c in ipairs(root:Children()) do
      if isGeo(c) then
        path[#path + 1] = c
        if tostring(c:GetClass()):find('Beam') then return true end
        if findBeam(c, path) then return true end
        path[#path] = nil
      end
    end
    return false
  end
  local function lastName(s) local n; for q in tostring(s):gmatch("'([^']*)'") do n = q end; return n end

  -- 燈型運動鏈
  local KIN, kinOf, kinN = {}, {}, 0
  local function kinFor(ft)
    if kinOf[ft] ~= nil then return kinOf[ft] end
    kinOf[ft] = false
    local geoRoot
    for _, c in ipairs(ft:Children()) do if tostring(c:GetClass()):find('Geometr') then geoRoot = c break end end
    if not geoRoot then return false end
    local info = {}
    local ok = pcall(function()
      for _, md in ipairs(ft.DMXModes:Children()) do
        for _, ch in ipairs(md.DMXChannels:Children()) do for _, lc in ipairs(ch:Children()) do for _, cf in ipairs(lc:Children()) do
          local a = gd(cf, 'Attribute')
          if (a == 'Pan' or a == 'Tilt') and not info[a] then
            info[a] = { geo = lastName(gd(ch, 'Geometry')), from = num(g(cf, 'PhysicalFrom')), to = num(g(cf, 'PhysicalTo')) }
          end
        end end end
        if info.Pan and info.Tilt then break end
      end
    end)
    if not (ok and info.Pan and info.Tilt and info.Pan.geo and info.Tilt.geo) then return false end
    local pPan = {}; if not findPath(geoRoot, info.Pan.geo, pPan) then return false end
    local pTilt = {}; if not findPath(pPan[#pPan], info.Tilt.geo, pTilt) then return false end
    local pBeam = {}; if not findBeam(pTilt[#pTilt], pBeam) then return false end
    local R1, t1 = compose(pPan)
    local R2, t2 = compose(pTilt)
    local R3 = compose(pBeam)
    local c = mv(R3, { 0, 0, -1 })
    kinN = kinN + 1
    local key = 'K' .. kinN
    local function rng(x) return f6(math.min(x.from, x.to)) .. '\t' .. f6(math.max(x.from, x.to)) end
    local row = { '#KIN', key, clean(ft.name), rng(info.Pan), rng(info.Tilt) }
    for _, v in ipairs(R1) do row[#row + 1] = f6(v) end
    for _, v in ipairs(t1) do row[#row + 1] = f6(v) end
    for _, v in ipairs(R2) do row[#row + 1] = f6(v) end
    for _, v in ipairs(t2) do row[#row + 1] = f6(v) end
    for _, v in ipairs(c) do row[#row + 1] = f6(v) end
    KIN[#KIN + 1] = table.concat(row, '\t')
    kinOf[ft] = key
    return key
  end

  -- 燈型光學資料（每個燈型＋模式）：光束總亮度、光束角／Field 角、光束型式、色溫、Dimmer 物理上限、Zoom 範圍
  local PHOT, photOf, photN, WARN = {}, {}, 0, {}
  local function topGeo(geoRoot, name)
    for _, c in ipairs(geoRoot:Children()) do local ok, n = pcall(function() return tostring(c.name) end); if ok and n == name then return c end end
  end
  local function photFor(ft, modeName)
    local ck = tostring(ft.name) .. '|' .. tostring(modeName)
    if photOf[ck] ~= nil then return photOf[ck] end
    photOf[ck] = false
    local geoRoot
    for _, c in ipairs(ft:Children()) do if tostring(c:GetClass()):find('Geometr') then geoRoot = c break end end
    if not geoRoot then return false end
    local md
    pcall(function() for _, m in ipairs(ft.DMXModes:Children()) do if tostring(m.name) == tostring(modeName) then md = m end end end)
    if not md then pcall(function() md = ft.DMXModes:Children()[1] end) end
    local start = md and topGeo(geoRoot, lastName(gd(md, 'Geometry')) or '') or geoRoot
    local lum, nb, first, seen = 0, 0, nil, 0
    local function walk(node, depth)
      if depth > 12 or seen > 4000 then return end
      for _, c in ipairs(node:Children()) do
        seen = seen + 1
        pcall(function() -- 有些子物件讀不到類別，跳過就好
          local cls = tostring(c:GetClass())
          if cls:find('Beam') then
            nb = nb + 1; lum = lum + num(g(c, 'LuminousIntensity')); first = first or c
          elseif cls:find('Reference') then
            local tgt = topGeo(geoRoot, lastName(gd(c, 'Geometry')) or '')
            if tgt then walk(tgt, depth + 1) end
          end
          if isGeo(c) then walk(c, depth + 1) end
        end)
      end
    end
    if select(2, pcall(function() return tostring(start:GetClass()) end)):find('Beam') then nb = 1; lum = num(g(start, 'LuminousIntensity')); first = start end
    walk(start, 0)
    if nb == 0 and start ~= geoRoot then walk(geoRoot, 0) end -- 模式的幾何底下沒有光束（光束放在最上層）就搜整個燈型
    if nb == 0 then return false end
    local dimMax, zMin, zMax = 0, nil, nil
    pcall(function()
      for _, ch in ipairs(md.DMXChannels:Children()) do for _, lc in ipairs(ch:Children()) do for _, cf in ipairs(lc:Children()) do
        local a = gd(cf, 'Attribute')
        local f1, f2 = num(g(cf, 'PhysicalFrom')), num(g(cf, 'PhysicalTo'))
        if a == 'Dimmer' then dimMax = math.max(dimMax, f1, f2) end
        if a == 'Zoom' then zMin = math.min(zMin or 1e9, f1, f2); zMax = math.max(zMax or -1e9, f1, f2) end
      end end end
    end)
    photN = photN + 1
    local key = 'P' .. photN
    PHOT[#PHOT + 1] = table.concat({ '#PHOT', key, clean(ft.name), clean(modeName), f6(lum), tostring(nb), g(first, 'BeamAngle'), g(first, 'FieldAngle'),
      clean(gd(first, 'BeamType')), g(first, 'ColorTemperature'), g(first, 'BeamRadius'), zMin and f6(zMin) or '', zMax and f6(zMax) or '', f6(dimMax) }, '\t')
    photOf[ck] = key
    return key
  end

  -- 燈型清單（Patch 顯示名稱 → 燈型物件）
  local FT = {}
  for i, ft in ipairs(Patch().FixtureTypes:Children()) do
    FT[tostring(i) .. ' ' .. tostring(ft.name)] = ft
    if ft.no then FT[tostring(ft.no) .. ' ' .. tostring(ft.name)] = ft end
    FT[tostring(ft.name)] = FT[tostring(ft.name)] or ft
  end

  local out = { 'FID\tName\tFixtureType\tX\tY\tZ\tRotX\tRotY\tRotZ\tMode\tOffsetPan\tOffsetTilt\tInv3DPan\tInv3DTilt\tKin\tPhot' }
  local nfx, nmov = 0, 0
  local function addFx(f)
    if f.fid == nil then return end
    local ftName = gd(f, 'FixtureType')
    local ft = FT[ftName]
    local key = ft and kinFor(ft) or false
    if key then nmov = nmov + 1 end
    local ph = false
    if ft then local ok, r = pcall(photFor, ft, gd(f, 'Mode')); if ok then ph = r elseif not WARN[ftName] then WARN[ftName] = '#WARN\t' .. clean(ftName) .. '\t' .. clean(r) end end
    if not ph and tonumber(f.fid) and not WARN[ftName] then WARN[ftName] = '#WARN\t' .. clean(ftName) .. '\t' .. (ft and '燈型裡找不到光束' or '找不到燈型') end
    out[#out + 1] = table.concat({ tostring(f.fid), clean(f.name), clean(ftName), g(f, 'PosX'), g(f, 'PosY'), g(f, 'PosZ'), g(f, 'RotX'), g(f, 'RotY'), g(f, 'RotZ'),
      clean(gd(f, 'Mode')), g(f, 'OFFSETPAN'), g(f, 'OFFSETTILT'), g(f, 'INVERT3DPAN'), g(f, 'INVERT3DTILT'), key or '', ph or '' }, '\t')
    nfx = nfx + 1
  end
  for _, st in ipairs(Patch().Stages:Children()) do
    for _, f in ipairs(st.Fixtures:Children()) do addFx(f) end
  end

  -- Position Preset：逐一匯出成暫存 XML，讀出每台燈的 Pan/Tilt
  local tmp = 'cs_preset_tmp.xml'
  local npr = 0
  local pool = DataPool().PresetPools[2]
  for _, p in ipairs(pool:Children()) do
    local ok = pcall(function() return p:Export(dir, tmp) end)
    local fh = ok and io.open(dir .. '/' .. tmp) or nil
    if fh then
      local x = fh:read('*a'); fh:close(); os.remove(dir .. '/' .. tmp)
      local V, order = {}, {}
      for attrs, body in x:gmatch('<Phaser([^>]*)>(.-)</Phaser>') do
        local idt, id, at = attrs:match('IDType="(%d+)"'), attrs:match(' ID="(%d+)"'), attrs:match('Attribute="([^"]+)"')
        local v = body:match('AbsolutePhys="([^"]+)"')
        local steps = select(2, body:gsub('<Step ', ''))
        if idt == '0' and id and v and (at == 'Pan' or at == 'Tilt') then
          if not V[id] then V[id] = {}; order[#order + 1] = id end
          V[id][at] = v
          if steps > 1 then V[id].fx = true end
        end
      end
      if #order > 0 then
        npr = npr + 1
        out[#out + 1] = '#PRESET\t2.' .. tostring(p.no) .. '\t' .. clean(p.name)
        for _, id in ipairs(order) do
          local v = V[id]
          out[#out + 1] = table.concat({ '#PV', '2.' .. tostring(p.no), id, v.Pan or '', v.Tilt or '', v.fx and 'fx' or '' }, '\t')
        end
      end
    end
  end
  for _, k in ipairs(KIN) do out[#out + 1] = k end
  for _, k in ipairs(PHOT) do out[#out + 1] = k end
  for _, k in pairs(WARN) do out[#out + 1] = k end
  local sn = ''
  pcall(function() local n = Root().ShowData:Get('Name', Enums.Roles.Display); if n then sn = tostring(n) end end)
  out[#out + 1] = '#SHOW\t' .. clean(sn) .. '\t' .. os.date('%Y-%m-%d %H:%M') .. '\tCueStudioExport 3'

  local fn = dir .. '/MA3_CueStudio_Export.txt'
  local o = io.open(fn, 'w'); if not o then ErrPrintf('CueStudio: 無法寫入 ' .. fn) return end
  o:write(table.concat(out, '\n'), '\n'); o:close()
  local msg = nfx .. ' 盞燈（搖頭燈 ' .. nmov .. ' 盞）、' .. npr .. ' 個 Position Preset'
  Printf('CueStudio: 已匯出 ' .. msg .. ' 到 ' .. fn)
  if not CS_OUT_DIR then pcall(MessageBox, { title = '已匯出給燈 Cue 工作台', message = msg .. '\n' .. fn, commands = { { value = 1, name = 'OK' } } }) end
end
