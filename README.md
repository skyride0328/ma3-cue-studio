# MA3 燈 Cue 工作台

上傳歌曲 → 自動分析段落與 BPM → 圖像化設定每段的燈具、顏色、位置與效果 → 3D 預覽 → 匯出 grandMA3 Sequence 外掛。

全部在瀏覽器裡執行，歌曲不會上傳到任何伺服器。

## 功能

1. **歌曲分析**：BPM（含半速／倍速候選）、拍號、搖擺感、調性、節奏類型、曲風推測、段落（前奏／主歌／導歌／副歌／間奏／橋段／尾奏）。段落邊界可在時間軸上拖曳、切開、合併。
2. **每段燈光設定**：依燈具群組選開關、亮度、顏色、位置（圖示選）、Zoom。
3. **效果**：呼吸、追逐、脈衝、頻閃、畫圓、左右擺、上下擺、雙色交替、彩虹；速度以拍為單位（8／4／2／1／½ 拍），相位可選同步、流動、鏡像、單雙。
4. **3D 預覽**：觀眾席／側面／俯視／台上四個視角，霧氣可調，光束打到觀眾區會標紅。
5. **規則檢查**：開頭全暗太久、結尾沒收、光束打觀眾、亮著在天空和舞台間換位置、一段顏色太多、地排 Beam 擋 LED 牆、換場幾乎全暗。
6. **從 MA3 抓燈位與 Position Preset（v1.2）**：`plugin/CueStudio_Export.lua` 在 MA3 執行（只讀取），匯出每盞燈的位置與角度、燈型 Pan/Tilt 軸幾何（含 Pan/Tilt Offset）、所有 Position Preset 的實際數值。匯入後 3D 用跟 MA3 一樣的運動模型算光束（美河堂 CAL 校正點實測誤差中位 0.7 cm、最大 2.3 cm），show 的 Preset 直接出現在位置選單，匯出時寫 `At Preset`；內建位置會換算成燈具實際打得到的 Pan/Tilt，效果與換位淡入也在 Pan/Tilt 上計算。
7. **光束與亮度照 show 的燈型資料（v1.3）**：外掛另外匯出每個燈型的 3D 光束亮度（Beam LuminousIntensity 加總 × Dimmer 上限）、光束角／Field 角、Wash/Spot 型式、Zoom 範圍，各燈亮度比例和 Zoom 角度跟 MA3 一致。3D 光束改成體積光：每個像素沿視線解析計算穿過光錐的那段，依「光通量 ÷ 截面積」累加煙霧散射（窄光束自然比較亮、離燈越遠越淡），加上前向散射（光束朝向鏡頭時特別亮）、緩慢流動的煙霧擾動、被舞台與物體遮住會截斷；落點改成用場景深度照亮實際表面（舞台、演出者、LED 牆），燈頭朝向鏡頭時有眩光。
8. **匯出 MA3**：下載 `.zip`（Plugin XML + Lua + 匯入說明），在 MA3 匯入外掛後執行，就會在指定的 Sequence 建好全部 Cue（含 Fade、Follow／時間觸發）。另可下載 Cue 表 CSV 與專案 JSON。

## 匯入 MA3 的方式

1. 在「💡 燈具與對應」填好每個燈具群組對應的 MA3 **Group 號碼**，以及顏色／位置／效果對應的 **Preset 號碼**（位置沒有對應就不會寫位置）。
2. 「⬇ 匯出 MA3」→ 下載 zip，解壓縮後把兩個檔案放到隨身碟的 `grandMA3/gma3_library/datapools/plugins/`。
3. MA3 裡開 Plugin 池 → Import → 選 `CueStudio_S###.xml` → 執行，確認後就會建立 Sequence。

> 建議先在空白 show 或備份過的 show 測試。外掛只會動你在匯出時指定的那個 Sequence 號碼。

## 限制

- YouTube／Spotify 等串流網址瀏覽器無法直接抓音訊，請先下載成音檔再拖進來；直接指向 mp3／wav 檔的網址可以載入（對方伺服器需允許跨網域）。
- 段落命名是依能量與重複度推測，邊界通常準，名稱可能要手動改。
- 光束方向、各燈亮度比例、Zoom 角度跟 MA3 一致（有匯入 MA3 資料時）；整體曝光、煙霧濃度與光暈是網頁的物理近似（不是 MA3 的渲染器），沒有陰影（被人擋住後方的地面仍會亮）、沒有 Gobo 圖案。
- 效果會轉成 MA3 Phaser 指令，實際樣子以控台為準。

## 本機開發

純靜態網頁，不需要編譯：

```bash
python3 -m http.server 8000
```

測試腳本在 `test/`（Node 18 以上）：`rules.mjs`、`ma3presets.mjs`；`pipeline.mjs`、`meihe.mjs` 要給 wav 路徑。

內建美河堂場館由 MA3 外掛的匯出檔產生：`node tools/build_meihe_venue.mjs tools/data/meihe_20261126_MA3_CueStudio_Export.txt`（會先用 CAL 校正 Preset 自我檢查）。
