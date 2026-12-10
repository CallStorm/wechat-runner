"""修复已经生成好的切图（不重新生成任何美术）。

背景：
    原来的 build_pack.py 里 cut_white() 的洪水填充只迭代了 4 次，
    只够清掉「贴图四周一圈」的白边；帧表源图和角色图有整块上百像素的白底，
    4 次填充填不满，残留的不透明白底让裁剪框把整张图算进 bbox，结果是：
      - icon_0..7 变成了 14×105 的细条（只切到硬币的一条缝）；
      - obstacle/prop 变成了「小图 + 大白边」，判定框会算错；
      - char_* 角色帧四周有一圈白色矩形，贴在场景里非常显眼。
    这里把填充改成跑到收敛，然后重新切一遍帧表、重新抠一遍角色帧。
    美术本身一个像素都没重新生成，只重新处理了背景和裁剪。

用法：python tools/art/fix_assets.py
"""
import json
import os

import numpy as np
from PIL import Image

ART = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(ART))
SRC = os.path.join(ART, "source")
OUT = os.path.join(ROOT, "assets", "img")

WHITE = 235   # 比这个暗算内容
GAP = 8       # 列间隙最小宽度

# 帧表 -> (前缀, 期望个数, 目标高度, 输出类型)
#   障碍/道具：统一高度 160，宽度按原始比例（保留原比例，判定框才准）
#   图标：塞进 64×64 的正方形，UI 里画起来尺寸才统一
#   （图标在屏幕上最大只画到 56 设计单位，3 倍屏也才 91 物理像素，
#     64px 源图足够，再大只是白占主包体积）
SHEETS = {
    "props_0.png": ("prop", 6, 160, "height"),
    "obstacles_0.png": ("obstacle", 6, 160, "height"),
    "icons_0.png": ("icon", 8, 64, "square"),
}

# 角色帧：统一缩放 + 脚底对齐（不逐帧拉伸，否则跑起来会「忽胖忽瘦」）
CHARS = [
    "char_run_0", "char_run_1", "char_run_2", "char_run_3",
    "char_air_0", "char_air_1",
]
CHAR_TARGET_H = 192
CHAR_PAD = 0.10      # 画布四周留白比例


def cut_white(img, thresh=WHITE):
    """白底转透明：只删与图像边缘连通的白色，保护图标内部的白色。

    两个容易踩的坑（都踩过）：
      1) 洪水填充必须迭代到收敛。原来的实现只跑 4 次，只够清掉贴图四周
         一圈的白边；帧表源图有上百像素的白底，4 次填不满，
         残留的不透明白底会把整张图算进 bbox（图标变成 14×105 的细条）。
      2) 已经透明的像素要保持透明。PNG 里透明像素的 RGB 往往是黑色，
         如果直接按「非白即不透明」重算 alpha，那圈黑边会变成实心黑框。
         所以：已经透明的像素算作背景（填充能穿过去），且结果保持透明。
    """
    rgba = np.array(img.convert("RGBA"))
    a = rgba[..., :3].astype(np.int16)
    alpha0 = rgba[..., 3]
    # 背景 = 接近白色，或者本来就是透明的
    bg = (a.min(axis=2) >= thresh) | (alpha0 == 0)

    reach = np.zeros_like(bg)
    reach[0, :] = bg[0, :]
    reach[-1, :] = bg[-1, :]
    reach[:, 0] |= bg[:, 0]
    reach[:, -1] |= bg[:, -1]
    while True:
        up = np.zeros_like(reach); up[1:, :] = reach[:-1, :]
        dn = np.zeros_like(reach); dn[:-1, :] = reach[1:, :]
        lf = np.zeros_like(reach); lf[:, 1:] = reach[:, :-1]
        rt = np.zeros_like(reach); rt[:, :-1] = reach[:, 1:]
        nxt = reach | (bg & (up | dn | lf | rt))
        if (nxt == reach).all():
            break
        reach = nxt

    out = rgba.copy()
    new_alpha = np.where(reach, 0, 255).astype(np.uint8)
    new_alpha[alpha0 == 0] = 0        # 本来就透明的继续保持透明
    out[..., 3] = new_alpha
    return Image.fromarray(out, "RGBA")


def content_boxes(img, expect):
    """按「内容行带 + 纯白列间隙」切出每个对象的包围盒。"""
    a = np.array(img.convert("RGB"))
    mask = a.min(axis=2) < WHITE
    rows = np.where(mask.any(axis=1))[0]
    if len(rows) == 0:
        return []
    top, bottom = int(rows[0]), int(rows[-1]) + 1

    # 只在内容行带里找列间隙，避免上下空白被算进来
    band = mask[top:bottom, :]
    cols = band.any(axis=0)
    boxes, start = [], None
    for x, has in enumerate(list(cols) + [False]):
        if has and start is None:
            start = x
        elif not has and start is not None:
            if x - start > GAP:
                boxes.append((max(0, start - 4), top, min(img.width, x + 4), bottom))
            start = None
    if len(boxes) != expect:
        print(f"  !! 切出 {len(boxes)} 个，期望 {expect} 个")
    return boxes


def to_height(img, target_h):
    """等比缩放到目标高度（保持比例，判定框宽度才准）。"""
    if img.height == 0:
        return img
    s = target_h / img.height
    return img.resize((max(1, int(round(img.width * s))), target_h), Image.LANCZOS)


def to_square(img, size):
    """等比缩放后居中放进正方形画布（UI 里画图标尺寸才统一）。"""
    s = min(size / img.width, size / img.height)
    w = max(1, int(round(img.width * s)))
    h = max(1, int(round(img.height * s)))
    small = img.resize((w, h), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(small, ((size - w) // 2, (size - h) // 2), small)
    return canvas


def fix_sheets(report):
    for src, (prefix, expect, target, mode) in SHEETS.items():
        path = os.path.join(SRC, src)
        if not os.path.exists(path):
            print("缺少源图", path)
            continue
        img = Image.open(path).convert("RGBA")
        boxes = content_boxes(img, expect)
        items = []
        for i, box in enumerate(boxes):
            piece = cut_white(img.crop(box))
            bbox = piece.getbbox()
            if bbox:
                piece = piece.crop(bbox)
            piece = to_height(piece, target) if mode == "height" else to_square(piece, target)
            fp = os.path.join(OUT, f"{prefix}_{i}.png")
            piece.save(fp, "PNG", optimize=True)
            items.append({"file": f"{prefix}_{i}.png", "px": list(piece.size),
                          "bytes": os.path.getsize(fp)})
            print(f"  {prefix}_{i}.png  {piece.size}  {os.path.getsize(fp)}B")
        report[prefix] = items


def fix_chars(report):
    """角色帧：抠掉白底 -> 统一缩放 -> 脚底对齐 -> 统一画布。

    关键点：所有帧用同一个缩放系数（不是每帧各自拉到同一高度），
    否则跑动循环里角色会忽胖忽瘦。脚底对齐到同一基线，
    否则播放时角色会上下跳。
    """
    raw = []
    for name in CHARS:
        path = os.path.join(OUT, f"{name}.png")
        if not os.path.exists(path):
            print("缺少角色帧", path)
            return
        img = cut_white(Image.open(path).convert("RGBA"))
        bbox = img.getbbox()
        if bbox:
            img = img.crop(bbox)
        raw.append((name, img))

    max_h = max(i.height for _, i in raw)
    scale = CHAR_TARGET_H / max_h

    scaled = []
    for name, img in raw:
        w = max(1, int(round(img.width * scale)))
        h = max(1, int(round(img.height * scale)))
        scaled.append((name, img.resize((w, h), Image.LANCZOS)))

    cw = max(i.width for _, i in scaled)
    ch = CHAR_TARGET_H
    canvas_w = int(cw * (1 + CHAR_PAD * 2))
    canvas_h = int(ch * (1 + CHAR_PAD))

    items = []
    for name, img in scaled:
        canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        # 脚底对齐：内容底部贴到画布底部
        canvas.paste(img, ((canvas_w - img.width) // 2, canvas_h - img.height), img)
        fp = os.path.join(OUT, f"{name}.png")
        canvas.save(fp, "PNG", optimize=True)
        items.append({"file": f"{name}.png", "px": list(canvas.size),
                      "bytes": os.path.getsize(fp)})
        print(f"  {name}.png  {canvas.size}  {os.path.getsize(fp)}B")
    report["char"] = items


def main():
    report = {}
    print('--- 帧表 ---')
    fix_sheets(report)
    print('--- 角色帧 ---')
    fix_chars(report)

    rp_path = os.path.join(ART, "pack_report.json")
    with open(rp_path, encoding="utf-8") as f:
        rp = json.load(f)
    for group in rp["groups"]:
        prefix = group.get("prefix")
        if prefix in report:
            group["items"] = report[prefix]
            group["count"] = len(report[prefix])
            group["total_bytes"] = sum(i["bytes"] for i in report[prefix])
            group["ok"] = group["count"] == group.get("expected", group["count"])
    rp["totals"]["image_bytes"] = sum(g["total_bytes"] for g in rp["groups"])
    rp["totals"]["total_bytes"] = rp["totals"]["image_bytes"] + rp["totals"]["audio_bytes"]
    rp["totals"]["total_kb"] = round(rp["totals"]["total_bytes"] / 1024, 1)
    rp["totals"]["headroom_kb"] = round(4096 - rp["totals"]["total_bytes"] / 1024, 1)
    with open(rp_path, "w", encoding="utf-8") as f:
        json.dump(rp, f, indent=2, ensure_ascii=False)
    print("体积报告已更新")


if __name__ == "__main__":
    main()
