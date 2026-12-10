"""角色帧（单图单主体，无切帧）+ 道具帧表（切分） -> 微信小游戏资源包。

角色帧来自参考图逐帧生成，不需要切分，只需要去白底 + 对齐。
道具/障碍/图标是帧表，用连通块聚类切分。
"""
import json, os
import numpy as np
from PIL import Image

ART = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ART, "out")

# 角色帧: 文件名 -> 输出名（已是单主体，直接处理）
CHAR_FRAMES = [
    ("frame_run0.png", "char_run_0"),
    ("frame_run1.png", "char_run_1"),
    ("frame_run2.png", "char_run_2"),
    ("frame_run3.png", "char_run_3"),
    ("frame_jump.png", "char_jump"),
    ("frame_hit.png",  "char_hit"),
]

# 帧表: 文件名 -> (前缀, 帧数, 单帧高度)
SHEETS = {
    "props_0.png":    ("prop",     6, 160),
    "obstacles_0.png": ("obstacle", 6, 160),
    "icons_0.png":    ("icon",     8, 96),
}


def cut_white(img, thresh=235):
    """白底转透明：只删与图像边缘连通的白色，保护角色内部的白色。

    两个坑（都踩过）：
      1) 洪水填充必须迭代到收敛。只跑 4 次只够清掉贴图四周一圈的白边，
         帧表源图有上百像素的白底，填不满，残留白底会把整张图算进 bbox，
         于是图标被切成 14×105 的细条、障碍变成「小图 + 大白边」。
      2) 已经透明的像素要保持透明。PNG 里透明像素的 RGB 往往是黑色，
         按「非白即不透明」重算 alpha 会把那圈黑边变成实心黑框。
    """
    rgba = np.array(img.convert("RGBA"))
    a = rgba[..., :3].astype(np.int16)
    alpha0 = rgba[..., 3]
    bg = (a.min(axis=2) >= thresh) | (alpha0 == 0)

    reach = np.zeros_like(bg)
    reach[0, :] = bg[0, :]; reach[-1, :] = bg[-1, :]
    reach[:, 0] |= bg[:, 0]; reach[:, -1] |= bg[:, -1]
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
    new_alpha[alpha0 == 0] = 0
    out[..., 3] = new_alpha
    return Image.fromarray(out, "RGBA")


def trim(img):
    bb = img.getbbox()
    return img.crop(bb) if bb else img


def normalize(frames, target_h, pad_ratio=0.10):
    """统一高度、脚底对齐、水平居中 —— 防止播放时角色跳动。"""
    norm = []
    for f in frames:
        t = trim(f)
        if t.height == 0:
            continue
        s = target_h / t.height
        w = max(1, int(round(t.width * s)))
        t = t.resize((w, target_h), Image.LANCZOS)
        canvas = Image.new("RGBA", (int(w * (1 + pad_ratio * 2)), int(target_h * (1 + pad_ratio))), (0, 0, 0, 0))
        canvas.paste(t, ((canvas.width - w) // 2, canvas.height - target_h), t)
        norm.append(canvas)
    wmax = max(c.width for c in norm)
    hmax = max(c.height for c in norm)
    out = []
    for c in norm:
        cc = Image.new("RGBA", (wmax, hmax), (0, 0, 0, 0))
        cc.paste(c, ((wmax - c.width) // 2, hmax - c.height), c)
        out.append(cc)
    return out


def split_sheet(img, n_expected):
    """帧表切分：按纯白列间隙。

    只用于道具/障碍/图标这类「互不关联、彼此不重叠」的对象 ——
    实测这三类用列分割 6/6/8 全部切对。
    角色动画帧不能用这个方法（相邻帧会横向重叠），角色走逐帧单图生成。
    """
    a = np.array(img.convert("RGB"))
    nonwhite = (a.min(axis=2) < 245).any(axis=0)
    boxes, start = [], None
    for x, has in enumerate(list(nonwhite) + [False]):
        if has and start is None:
            start = x
        elif not has and start is not None:
            if x - start > 8:
                boxes.append((max(0, start - 4), 0, min(img.width, x + 4), img.height))
            start = None
    return boxes


def main():
    os.makedirs(OUT, exist_ok=True)
    report = {"groups": [], "totals": {}}

    # --- 角色帧（逐帧生成，无需切分）---
    char_imgs = []
    for src, name in CHAR_FRAMES:
        p = os.path.join(ART, src)
        if not os.path.exists(p):
            continue
        char_imgs.append(cut_white(Image.open(p).convert("RGBA")))
    if char_imgs:
        # 跑姿 4 帧一组统一尺寸（互相之间必须严格一致，否则播放会抖）
        run = char_imgs[:4]
        air = char_imgs[4:]
        groups = [("char_run", run, 192), ("char_air", air, 192)]
        for prefix, imgs, th in groups:
            if not imgs:
                continue
            norm = normalize(imgs, target_h=th)
            items = []
            for i, f in enumerate(norm):
                fp = os.path.join(OUT, f"{prefix}_{i}.png")
                f.save(fp, "PNG", optimize=True)
                items.append({"file": os.path.basename(fp), "px": list(f.size),
                              "bytes": os.path.getsize(fp)})
            report["groups"].append({
                "kind": "character_frames", "prefix": prefix,
                "count": len(items), "items": items,
                "total_bytes": sum(i["bytes"] for i in items)})

    # --- 道具/障碍/图标（帧表，切分）---
    for src, (prefix, expect, th) in SHEETS.items():
        p = os.path.join(ART, src)
        if not os.path.exists(p):
            continue
        img = Image.open(p).convert("RGBA")
        boxes = split_sheet(img, expect)
        cut = [cut_white(img.crop(b)) for b in boxes]
        norm = normalize(cut, target_h=th)
        items = []
        for i, f in enumerate(norm):
            fp = os.path.join(OUT, f"{prefix}_{i}.png")
            f.save(fp, "PNG", optimize=True)
            items.append({"file": os.path.basename(fp), "px": list(f.size),
                          "bytes": os.path.getsize(fp)})
        report["groups"].append({
            "kind": "sheet", "source": src, "prefix": prefix,
            "expected": expect, "count": len(items),
            "ok": len(items) == expect, "items": items,
            "total_bytes": sum(i["bytes"] for i in items)})

    # --- 背景：3 层视差 + JPEG ---
    bg_src = os.path.join(ART, "bg_0.png")
    if os.path.exists(bg_src):
        img = Image.open(bg_src).convert("RGB")
        w, h = img.size
        bands = {"bg_far": (0, 0, w, int(h * 0.66)),
                 "bg_mid": (0, int(h * 0.30), w, int(h * 0.80)),
                 "bg_road": (0, int(h * 0.70), w, h)}
        items = []
        for name, box in bands.items():
            c = img.crop(box)
            scale = min(1.0, 1024 / c.width)
            c = c.resize((int(c.width * scale), int(c.height * scale)), Image.LANCZOS)
            fp = os.path.join(OUT, f"{name}.jpg")
            c.save(fp, "JPEG", quality=80, optimize=True)
            items.append({"file": os.path.basename(fp), "px": list(c.size),
                          "bytes": os.path.getsize(fp)})
        report["groups"].append({"kind": "background", "prefix": "bg",
                                 "count": len(items), "items": items,
                                 "total_bytes": sum(i["bytes"] for i in items)})

    # --- 音频：wav -> mp3 ---
    audio = []
    for wav in sorted(os.listdir(ART)):
        if not wav.endswith(".wav"):
            continue
        mp3 = os.path.join(OUT, wav.replace(".wav", ".mp3"))
        os.system(f'ffmpeg -y -loglevel error -i "{os.path.join(ART, wav)}" '
                  f'-codec:a libmp3lame -b:a 48k "{mp3}"')
        if os.path.exists(mp3):
            audio.append({"file": os.path.basename(mp3),
                          "wav_bytes": os.path.getsize(os.path.join(ART, wav)),
                          "mp3_bytes": os.path.getsize(mp3)})
    report["audio"] = audio

    img_total = sum(g["total_bytes"] for g in report["groups"])
    aud_total = sum(a["mp3_bytes"] for a in audio)
    report["totals"] = {
        "image_bytes": img_total, "audio_bytes": aud_total,
        "total_bytes": img_total + aud_total,
        "total_kb": round((img_total + aud_total) / 1024, 1),
        "main_package_limit_kb": 4096,
        "headroom_kb": round(4096 - (img_total + aud_total) / 1024, 1),
    }
    with open(os.path.join(ART, "pack_report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)

    for g in report["groups"]:
        extra = "" if g["kind"] != "sheet" else ("  OK" if g["ok"] else f"  !! 期望{g['expected']}")
        print(f"{g['prefix']:10} {g['count']:2}个  {g['total_bytes']/1024:7.1f}KB{extra}")
    print(json.dumps(report["totals"], indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
