# 抹色盤 Smear Palette

擬真塗抹調色盤：像真的顏料一樣抹開、混色，再用吸管把色號帶走。

- **真的顏料混色**：用 Kubelka-Munk 光譜模型，藍 + 黃 = 綠，不是數位 RGB 那種灰灰的混色
- **塗抹手感**：筆刷有筆毛刷痕、會沾到底下的顏色、顏料會慢慢用完；抹刀可以推開、拖曳顏料
- **色號輸出**：HEX / RGB / HSL / CMYK（參考值），一鍵複製
- **色票收藏**：存在瀏覽器裡，可以匯出成 CSS 變數或 JSON
- **零 runtime 依賴**，純前端，gzip 後大約 13 KB

## 快速開始

```bash
npm install
npm run dev      # 開發伺服器
npm run build    # 打包到 dist/
```

## 操作

| 動作 | 方式 |
|---|---|
| 筆刷 / 抹刀 / 吸管 | `B` / `S` / `I` |
| 任何工具下臨時取色 | 按住 `Alt` 點一下 |
| 筆刷大小 | `[` / `]` |
| 復原 | `Ctrl/⌘ + Z` |

- **流量**：每一下筆刷放出多少顏料
- **濕度**：筆刷從調色盤上沾起多少顏料（越濕混色越明顯）
- **每一筆都洗筆**：取消勾選的話，筆上會留著上一筆混到的顏色

## 架構

```
src/
├── pigment.ts       混色引擎（K-M 光譜混色，逐像素用、零配置記憶體）
├── spectralData.ts  光譜基底曲線 + CIE 配色函數（取自 spectral.js）
├── surface.ts       調色盤畫布：顏料量 / 顏色緩衝、筆刷沾取模型、筆毛、復原、髒區渲染
├── color.ts         HEX / RGB / HSL / CMYK 轉換
├── pigments.ts      預設壓克力顏料（近似色）
└── main.ts          UI 與指標事件
```

每個像素存 **線性 RGB 顏色 + 顏料量**。筆刷有自己的小儲存槽（顏色 + 顏料量），每一下都會：

1. 從儲存槽**放下**顏料，用 K-M 和底下的顏料混合
2. 從調色盤**沾起**顏料，筆上的顏色會漸漸被污染
3. 筆毛強度沿著運筆的垂直方向分佈，畫出順著方向的刷痕

## Roadmap

- [x] **Phase 1**：塗抹混色、吸管、色號輸出、色票
- [ ] **Phase 2**：WebGL 顏料質感（厚塗、光影、乾濕）
- [ ] **Phase 3**：配方反推（目標色 → 用手上的顏料怎麼調）+ ΔE 色差 + 比例圖
- [ ] **Phase 4**：ICC 色彩描述檔 CMYK、可外掛色庫、顏料校正
- [ ] **Phase 5**：Pantone 近似對照（需授權或使用者自行匯入色庫）

## 授權

MIT。光譜資料與混色方法來自 [spectral.js](https://github.com/rvanwijnen/spectral.js)（MIT），詳見 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
