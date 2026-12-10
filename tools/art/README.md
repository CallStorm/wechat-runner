# 微信小游戏《外卖员跑酷》—— 素材管线

本目录是素材生产的可复用管线。输入是 AI 生成的原始 PNG，输出是可直接放进微信小游戏主包的资源。

## 背景

AI 生成整张「帧表」是错的：模型不遵守帧边界，相邻帧会横向重叠而切不开；同一角色在不同帧表里造型还会漂移。

因此分两类处理：

- **角色动画帧**：逐帧单独生成，用一张角色设定图当参考图喂给模型锁定造型。单图单主体，不存在切帧问题。
- **道具 / 障碍 / 图标**：互不关联，仍用「一张图排一排」的帧表，按纯白列间隙切分。

## 目录

```
art/
  gen_frames.sh       角色帧生成（treg CLI，可重跑）
  build_pack.py       帧表 -> 切分/去白底/对齐/压缩 -> out/
  ref_char.png        角色设定图（参考图源）
  out/                产物
```

## 用法

### 1. 角色帧

```bash
bash gen_frames.sh
```

用 `treg call replicate.image-gen.nano-banana-2-1 --await` 逐帧生成，
每帧 $0.0336（nano-banana-2.1，1K，PNG）。
参考图 URL 由 `treg host ref_char.png` 得到（有效期 7 天，过期需重新 host）。

### 2. 帧表处理

```bash
python build_pack.py
```

产出 `out/` 并写 `pack_report.json`（体积清单）。

## 处理要点

### 白底转透明

不能简单按亮度阈值把白色设透明 —— 会吃掉角色身上的白色（眼睛、衬衫）。
正确做法：只删除**与图像边缘连通**的白色区域（flood fill），角色内部的白色保留。

### 帧切分

道具类帧表用「纯白列间隙」切，间隙需 > 8px。
角色类不要切，参考图逐帧生成。

### 尺寸对齐

所有帧统一高度，脚底对齐到同一基线，水平居中。
否则播放时角色会上下跳动。

### 不要 palette 量化

实测把 PNG 量化成 128 色，不透明像素从 7513 掉到 1062，边缘抗锯齿被毁。
每帧只有 ~9KB，没必要量化。

## 体积参考

| 资源 | 体积 |
|---|---|
| 角色 4 帧 PNG | 34.5 KB |
| 道具 6 件 PNG | 16.4 KB |
| 障碍 6 件 PNG | 14.1 KB |
| UI 图标 8 个 PNG | 6.3 KB |
| 背景 3 层 JPEG | 166.6 KB |
| 音效（WAV→MP3 48k） | ~2.5 KB / 条 |
| 中文语音（3 秒 WAV→MP3） | 18 KB |
| **合计** | **~300 KB** |

微信小游戏主包上限 4MB，素材完全塞得下，不需要分包或 CDN 远程加载。

## 音效来源

OpenGameArt 的 CC0 音效（`https://opengameart.org/sites/default/files/*.zip`）可直接下载，
商用无风险。示例：`coin_sounds.zip`（CC0，10 个金币音）。
WAV 一律转 MP3（`ffmpeg -codec:a libmp3lame -b:a 48k`），体积降到 1/10。

## 中文语音

`treg call google-ai.voice-gen.gemini-3-8-flash-tts`，一句话约 $0.0007。
输出 24kHz 单声道 WAV，转 MP3 后体积降 8 倍。
风格控制放在 `speechMetadata.style`，不要写进 `text`（会被念出来）。
