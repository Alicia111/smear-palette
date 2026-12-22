# DESIGN.md

> 由 unslop-design skill 產生。之後修改介面時，請沿用這裡的決定。

## 風格

- **風格包**：quiet（Quiet 性冷淡）
- **混搭**：無
- **選擇日期**：2026-12-22
- **為什麼選它**：調色工具的介面不該帶顏色，畫面上只有顏料是彩色的，才不會干擾使用者判斷混出來的顏色。

## Tokens

```css
:root {
  /* 從 styles/quiet/spec.md 複製；顏色從暖灰改成中性灰（見下方「專案專屬的決定」） */
  --bg:      #f2f2f1;  /* spec: #f3f1ec */
  --surface: #e8e8e6;  /* spec: #ebe8e1 */
  --fg:      #2a2a29;  /* spec: #2a2926 */
  --muted:   #6b6b69;  /* spec: #6f6c65，對 --bg 約 4.8:1 */
  --line:    #d6d6d3;  /* spec: #d9d5cc */
  --accent:  var(--fg);
  --danger:  #a5493b;  /* 只用在錯誤狀態 */

  --font-sans: 'IBM Plex Sans', 'Noto Sans TC', system-ui, sans-serif;
  --font-mono: 'IBM Plex Mono', ui-monospace, monospace;

  --text-xs: 12px; --text-sm: 14px; --text-base: 15px;
  --text-lg: 20px; --text-xl: 28px; --text-2xl: 38px;

  --space-1: 4px;  --space-2: 8px;  --space-3: 16px; --space-4: 24px;
  --space-5: 40px; --space-6: 64px;

  --radius: 0;
  --ease: cubic-bezier(.2, 0, 0, 1);
  --dur: 150ms;
}
```

## 專案專屬的決定

- **顏色改成中性灰**：quiet 原本是暖灰。抹色盤是調色工具，介面帶一點暖色就會讓顏料看起來偏色，所以所有灰階都去掉色偏。畫布上的「陶瓷底」也改成無色偏的白（Phase 2 之後在 `src/renderer.ts` 的 shader 和 Canvas 2D 退回版本裡）。
- **顏料圓點、筆刷預覽是圓形**：它們代表一坨顏料，不是 UI 元件，所以保留圓形，但拿掉立體高光和陰影，只留 1px 細邊讓白色顏料看得到。
- **刪除用的 × 一直顯示**：自訂顏料和色票的刪除按鈕不再只在滑鼠移上去才出現，手機也點得到；鍵盤選到時按 Delete / Backspace 也能刪。
- **主要按鈕只有一個**：「存成色票」是框線按鈕，其他動作（拿來當顏料、複製成 CSS、下載 JSON、複製色號）都是文字連結。
- **配方反推的「調法」說明借用 Editorial 的字體**（Phase 3 已套用）：只借字體這一個軸，`--font-serif: 'Newsreader', 'Noto Serif TC'`，用在調法的標題、步驟和附註；配色、版型、細線仍然是 Quiet。Editorial 的粗細雙線、深紅強調色不用。
- **配方區用 1:2 不對稱分欄**：左欄是輸入（目標色、RGB／CMYK 比例條、顏料數量、手上有的顏料），右欄是結果和調法。900px 以下改成單欄。
- **配方列的「目標／混出來」上下對照色塊**是每一列的視覺重點；目前顯示調法的那一列用 1px 外框標示，不用底色。
- **配方的比例條用顏料本身的顏色**：這是資料（顏料），不是介面裝飾，所以不違反「介面不帶彩色」。RGB／CMYK 比例條則一律用 `--fg`。
- **「建議」標籤一次只出現一個**，標在最簡單而且 ΔE < 2 的配方上。

## 不要做的事

- 繼承 unslop-design `references/anti-slop.md` 的全部規則
- 介面任何地方都不要加飽和色或暖色調，彩色只留給顏料本身
- 不要加陰影、圓角卡片、位移或縮放動畫
- **Phase 4「印刷、色庫與校正」區**：三欄等寬，每欄頂端一條 1px `--fg` 細線當作分組，不用卡片。900px 以下改成單欄。
- **印刷預覽**是取色卡裡的一對並排色塊（左螢幕、右印刷），只用色塊和文字，不加警告色；超出色域用文字說明。
- **檔案上傳**用 ghost 按鈕包住隱藏的 `<input type="file">`，鍵盤焦點用 `:focus-within` 顯示外框。
- **校正區的「儲存校正」是這一區唯一的實心按鈕**，其他都是 ghost 或文字連結。
