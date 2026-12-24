# 我家的貓會後空翻

2D web game：控制肥橙貓後空翻，操作有難度，每跳完生成分享卡（空中翻騰 X 周）。

- 純前端：HTML/CSS/JavaScript，本地 Canvas2D 引擎（`assets/canvas-engine.js`），GSAP 緩動
- 唔靠 CDN、唔靠 WebGL，硬件加速冇開都顯示到貓
- 9:16 直版手機優先，桌面置中
- 全程 0.5 倍速；判定偏差 ≤18° 成功、≤6° 完美；成功上限約 1098°/3.05 周
- 分享卡四級：失敗 / 1周 / 2周高手 / 3周超級撒亞貓

## 分工
- **Code 維護：GitHub Copilot**（見 `AGENTS.md`）
- **美術：Antigravity CLI**（見 `docs/ART-BRIEF.md`）
- **管理/驗收：Muse（卡爾·漢普頓）**，用戶批准先上 git

## 本地運行
直接開 `index.html`，或任何靜態 server。
