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

- **顏色改成中性灰**：quiet 原本是暖灰。抹色盤是調色工具，介面帶一點暖色就會讓顏料看起來偏色，所以所有灰階都去掉色偏。畫布上的「陶瓷底」也改成無色偏的白（`src/surface.ts` 的 `buildBackground`）。
- **顏料圓點、筆刷預覽是圓形**：它們代表一坨顏料，不是 UI 元件，所以保留圓形，但拿掉立體高光和陰影，只留 1px 細邊讓白色顏料看得到。
- **刪除用的 × 一直顯示**：自訂顏料和色票的刪除按鈕不再只在滑鼠移上去才出現，手機也點得到；鍵盤選到時按 Delete / Backspace 也能刪。
- **主要按鈕只有一個**：「存成色票」是框線按鈕，其他動作（拿來當顏料、複製成 CSS、下載 JSON、複製色號）都是文字連結。
- **之後文字多的頁面**（例如 Phase 3 配方反推的說明頁）可以考慮 Editorial 雜誌風的字體；混搭時依 skill 的混搭規則，配色仍沿用這裡的中性灰。

## 不要做的事

- 繼承 unslop-design `references/anti-slop.md` 的全部規則
- 介面任何地方都不要加飽和色或暖色調，彩色只留給顏料本身
- 不要加陰影、圓角卡片、位移或縮放動畫
