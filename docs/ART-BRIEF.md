# ART-BRIEF.md — Antigravity CLI 美術守則

你係呢隻 game 嘅美術。管理者係 Muse，用戶批准先上 git。

## 風格（沿用，唔准改）
- 日系搞笑遊戲風，cel shading、粗描邊、鮮明平塗，唔寫實
- 主角肥橙貓：忌廉肚/嘴、深橙虎紋、粉紅鼻耳肉球；婆婆灰髮髻圓眼鏡紫花衫忌廉圍裙；柴犬橙忌廉捲尾紅頸圈鈴鐺
- 表情：貓認真/螺旋暈眩眼（啱啱2隻眼）伸脷/開心/舔手滿足/瞓/呵欠；婆婆平靜震驚歡呼擔心；柴犬坐疑惑興奮驚恐
- 場景日式庭院：藍天、瓦頂屋、緣側木台、晾衫、風向袋、電線桿、水泥牆、泥地踏腳石；冇落地墊
- 分享卡沿用現有版面，焦點笑點唔係分數

## 動畫流程（agent-sprite-forge）
master still 定版 → 每動作 sprite sheet → 切格去白底去白邊 → bottom-center pivot 腳底鎖同一 baseline → 統一大小 → retime（瞓 ping-pong 260ms、舔130ms+開心停800ms、伸140ms+呵欠停500ms、準備100ms、蓄力播一次停尾幀）→ squash-and-stretch + 瞓/伸 55ms cross-fade → 匯出 atlas WebP

## 交付
- 新圖放 `assets/`，檔名講明用途；唔好改 code（index.html 歸 Copilot）
- 每批交付附 contact sheet 俾管理者驗收：冇白邊、腳貼地、表情啱、大小一致

## Token 節省
- 報告簡短，唔好長篇 QC 表；QC 數字只報唔合格項
- 生成圖片前定版參考，減少重生；一次生成一批
- 簡單任務用平模型分流配額
