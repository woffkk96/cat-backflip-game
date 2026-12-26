#!/usr/bin/env python3
"""Pack all 8 approved cat actions into tight-cropped compressed split WebP atlases
and run comprehensive per-frame QC on the decoded WebP round-trip frames.

Approved actions:
  1. ready  (.forge/ready-30f-v5/registered, 30f)
  2. lick   (.forge/lick-30f-v4/registered, trimmed f00..f37 = 38f:
             3x licks + paw-down + satisfied smile + 2f all-fours return;
             trims off f38..f59 redundant stretch/shake/proud/loop-return)
  3. wake   (.forge/wake-60f-v3/registered, 60f)
  4. proud  (.forge/proud-30f/registered, 30f)
  5. air    (.forge/air-30f/registered, 30f, 360deg CCW at 12deg/f)
  6. land   (.forge/land-30f/registered, 30f: f00..f14 success, f15..f29 fail)
  7. jump   (.forge/jump-30f/registered, 30f: coil -> surge -> takeoff -> ascent)
  8. sleep  (.forge/sleep-30f-v2/registered, 30f: doze -> loaf -> curl -> side -> roll -> belly)

Outputs:
  - assets/cat-atlas-<action>.webp  (8 split compressed WebP atlases, <= 4096px)
  - assets/cat-atlases.json         (manifest with grid, crop, exact pivot anchors, delays, sizes)
  - .forge/atlas-qc/qc-report.json  (per-frame QC metrics on decoded WebP frames)
  - .forge/atlas-qc/qc-<action>.png (decoded WebP contact sheets with baseline/pivot guides)
"""

from __future__ import annotations

import glob
import json
import math
import os
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageSequence

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "assets"
QC_DIR = REPO / ".forge" / "atlas-qc"

SRC_W = 500
SRC_H = 460
REF_CX = 250
REF_CY = 230
GROUND_Y = 444
WEBP_QUALITY = 82
WEBP_METHOD = 6
MAX_ATLAS_DIM = 4096

ACTIONS = [
    {
        "name": "ready",
        "dir": REPO / ".forge" / "ready-30f-v5" / "registered",
        "pattern": "ready_*.png",
        "gif": REPO / "docs" / "previews" / "ready-30f-v5.gif",
        "limit": 30,
        "priority": 0,
        "grounded_frames": list(range(30)),
    },
    {
        "name": "jump",
        "dir": REPO / ".forge" / "jump-30f" / "registered",
        "pattern": "jump_*.png",
        "gif": REPO / "docs" / "previews" / "jump-30f.gif",
        "limit": 30,
        "priority": 1,
        "grounded_frames": list(range(18)),  # f00..f17 grounded, f18..f29 airborne
    },
    {
        "name": "air",
        "dir": REPO / ".forge" / "air-30f" / "registered",
        "pattern": "air_*.png",
        "gif": REPO / "docs" / "previews" / "air-30f.gif",
        "limit": 30,
        "priority": 1,
        "grounded_frames": [],
    },
    {
        "name": "land",
        "dir": REPO / ".forge" / "land-30f" / "registered",
        "pattern": "land_*.png",
        "gif": REPO / "docs" / "previews" / "land-30f.gif",
        "limit": 30,
        "priority": 1,
        # f00..f02 & f15..f16 airborne drop; f24 has 6px elastic bounce pop
        "grounded_frames": [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 21, 22, 23, 25, 26, 27, 28, 29],
    },
    {
        "name": "lick",
        "dir": REPO / ".forge" / "lick-30f-v4" / "registered",
        "pattern": "lick_v4_*.png",
        "gif": REPO / "docs" / "previews" / "lick-30f-v4.gif",
        "limit": 38,  # trimmed f00..f37 (removes redundant stretch/shake/proud/loop f38..f59)
        "priority": 2,
        "grounded_frames": list(range(38)),
    },
    {
        "name": "proud",
        "dir": REPO / ".forge" / "proud-30f" / "registered",
        "pattern": "proud_*.png",
        "gif": REPO / "docs" / "previews" / "proud-30f.gif",
        "limit": 30,
        "priority": 2,
        "grounded_frames": list(range(30)),
    },
    {
        "name": "sleep",
        "dir": REPO / ".forge" / "sleep-30f-v2" / "registered",
        "pattern": "sleep_*.png",
        "gif": REPO / "docs" / "previews" / "sleep-30f-v2.gif",
        "limit": 30,
        "priority": 2,
        "grounded_frames": list(range(30)),
    },
    {
        "name": "wake",
        "dir": REPO / ".forge" / "wake-60f-v3" / "registered",
        "pattern": "wake_*.png",
        "gif": REPO / "docs" / "previews" / "wake-60f-v3.gif",
        "limit": 60,
        "priority": 2,
        "grounded_frames": list(range(60)),
    },
]


def load_gif_delays(gif_path: Path, count: int) -> list[int]:
    with Image.open(gif_path) as im:
        durs = [int(f.info.get("duration", 100)) for f in ImageSequence.Iterator(im)]
    assert len(durs) >= count, f"{gif_path} has {len(durs)} frames < {count}"
    return durs[:count]


def choose_grid(n: int, cw: int, ch: int) -> tuple[int, int]:
    cols = max(1, math.ceil(math.sqrt(n * ch / cw)))
    rows = math.ceil(n / cols)
    while cols * cw > MAX_ATLAS_DIM and cols > 1:
        cols -= 1
        rows = math.ceil(n / cols)
    assert cols * cw <= MAX_ATLAS_DIM and rows * ch <= MAX_ATLAS_DIM, (
        f"Atlas exceeds {MAX_ATLAS_DIM}px: {cols*cw}x{rows*ch}"
    )
    return cols, rows


def render_qc_sheet(name: str, dec_frames: list[np.ndarray], cx: int, cy: int,
                    gy: int, grounded_set: set[int], out_path: Path) -> None:
    """Render decoded WebP frames onto courtyard sky/dirt backdrop with baseline & pivot guides."""
    n = len(dec_frames)
    fh, fw = dec_frames[0].shape[:2]
    thumb_w = 200
    scale = thumb_w / fw
    thumb_h = max(1, int(round(fh * scale)))
    cols = 10 if n >= 38 else 6
    rows = math.ceil(n / cols)
    pad = 4
    header = 26
    sheet = Image.new("RGBA", (cols * (thumb_w + pad) + pad, rows * (thumb_h + pad) + pad + header), (28, 36, 48, 255))
    draw = ImageDraw.Draw(sheet)
    draw.text((8, 6), f"QC DECODED WEBP: {name} ({n}f, cell {fw}x{fh}, q={WEBP_QUALITY})", fill=(240, 248, 255, 255))

    gy_s = int(round(gy * scale))
    cx_s = int(round(cx * scale))

    for i, arr in enumerate(dec_frames):
        r, c = divmod(i, cols)
        ox = pad + c * (thumb_w + pad)
        oy = header + pad + r * (thumb_h + pad)
        # Alternating courtyard / dark cell bg to catch any halo immediately
        tile = Image.new("RGBA", (thumb_w, thumb_h), (121, 201, 242, 255) if (i % 2 == 0) else (36, 44, 58, 255))
        td = ImageDraw.Draw(tile)
        if i in grounded_set and 0 <= gy_s < thumb_h:
            td.rectangle([0, gy_s, thumb_w, thumb_h], fill=(198, 159, 114, 255) if (i % 2 == 0) else (62, 52, 46, 255))
            td.line([(0, gy_s), (thumb_w, gy_s)], fill=(255, 60, 60, 220), width=1)
        if 0 <= cx_s < thumb_w:
            td.line([(cx_s, 0), (cx_s, thumb_h)], fill=(60, 255, 120, 120), width=1)
        fr_img = Image.fromarray(arr, "RGBA").resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
        tile.alpha_composite(fr_img)
        td = ImageDraw.Draw(tile)
        td.text((4, 3), f"{i:02d}", fill=(255, 255, 255, 255))
        sheet.paste(tile, (ox, oy))
    sheet.convert("RGB").save(out_path, optimize=True)


def pack_all() -> None:
    QC_DIR.mkdir(parents=True, exist_ok=True)
    manifest = {
        "frameW": SRC_W,
        "frameH": SRC_H,
        "refCx": REF_CX,
        "refCy": REF_CY,
        "groundY": GROUND_Y,
        "webpQuality": WEBP_QUALITY,
        "atlases": {},
    }
    qc_summary = {"totalFrames": 0, "totalBytes": 0, "failures": [], "actions": {}}

    for cfg in ACTIONS:
        name = cfg["name"]
        files = sorted(glob.glob(str(cfg["dir"] / cfg["pattern"])))[: cfg["limit"]]
        n = len(files)
        assert n == cfg["limit"], f"{name}: expected {cfg['limit']} frames, got {n}"
        delays = load_gif_delays(cfg["gif"], n)

        src_imgs = [Image.open(f).convert("RGBA") for f in files]
        for idx, im in enumerate(src_imgs):
            assert im.size == (SRC_W, SRC_H), f"{name}[{idx}] bad size {im.size}"

        # Tight uniform union bbox across all frames in this action (+2px safe pad, mult of 4)
        x0, y0, x1, y1 = SRC_W, SRC_H, 0, 0
        for im in src_imgs:
            bb = im.getbbox()
            assert bb is not None, f"{name} has empty frame"
            x0 = min(x0, bb[0])
            y0 = min(y0, bb[1])
            x1 = max(x1, bb[2])
            y1 = max(y1, bb[3])
        pad = 2
        x0 = max(0, x0 - pad)
        y0 = max(0, y0 - pad)
        x1 = min(SRC_W, x1 + pad)
        y1 = min(SRC_H, y1 + pad)
        cw = ((x1 - x0 + 3) // 4) * 4
        ch = ((y1 - y0 + 3) // 4) * 4
        if x0 + cw > SRC_W:
            x0 = max(0, SRC_W - cw)
        if y0 + ch > SRC_H:
            y0 = max(0, SRC_H - ch)

        cols, rows = choose_grid(n, cw, ch)
        atlas_w = cols * cw
        atlas_h = rows * ch
        atlas = Image.new("RGBA", (atlas_w, atlas_h), (0, 0, 0, 0))

        src_crops = []
        for i, im in enumerate(src_imgs):
            r, c = divmod(i, cols)
            crop = im.crop((x0, y0, x0 + cw, y0 + ch))
            src_crops.append(np.array(crop))
            atlas.paste(crop, (c * cw, r * ch))

        out_file = ASSETS / f"cat-atlas-{name}.webp"
        atlas.save(out_file, format="WEBP", quality=WEBP_QUALITY, method=WEBP_METHOD)
        file_bytes = out_file.stat().st_size

        # Round-trip decode WebP and run per-frame QC on EVERY frame!
        dec_atlas = np.array(Image.open(out_file).convert("RGBA"))
        assert dec_atlas.shape == (atlas_h, atlas_w, 4), f"{name} decoded shape mismatch"

        grounded_set = set(cfg["grounded_frames"])
        local_ground_y = GROUND_Y - y0
        local_cx = REF_CX - x0
        local_cy = REF_CY - y0

        dec_frames = []
        frame_qc = []
        min_psnr = 999.0
        max_alpha_diff = 0
        clip_count = 0
        ground_err_max = 0
        bleed_count = 0

        for i in range(n):
            r, c = divmod(i, cols)
            src_arr = src_crops[i]
            dec_arr = dec_atlas[r * ch : (r + 1) * ch, c * cw : (c + 1) * cw]
            dec_frames.append(dec_arr)

            # 1. Exact alpha integrity & RGB PSNR
            sa = src_arr[..., 3]
            da = dec_arr[..., 3]
            a_diff = int(np.abs(sa.astype(np.int16) - da.astype(np.int16)).max())
            max_alpha_diff = max(max_alpha_diff, a_diff)

            mask = sa > 20
            mse = float(((src_arr[mask, :3].astype(np.float32) - dec_arr[mask, :3].astype(np.float32)) ** 2).mean())
            psnr = 10.0 * math.log10((255.0 * 255.0) / max(mse, 1e-6))
            min_psnr = min(min_psnr, psnr)

            # 2. Cell border bleed / clipping check (1px outer border must stay transparent)
            border_max_a = int(max(da[0, :].max(), da[-1, :].max(), da[:, 0].max(), da[:, -1].max()))
            if border_max_a > 16:
                clip_count += 1
                qc_summary["failures"].append(f"{name}[{i:02d}] border alpha={border_max_a}")

            # 3. Ground baseline check on grounded frames
            ys, xs = np.where(da >= 128)
            area = int(len(ys))
            bot_y = int(ys.max()) if area else -1
            g_err = abs(bot_y - local_ground_y) if i in grounded_set else 0
            if i in grounded_set:
                ground_err_max = max(ground_err_max, g_err)
                if g_err > 2:
                    qc_summary["failures"].append(f"{name}[{i:02d}] ground bot_y={bot_y} vs {local_ground_y}")

            # 4. Transparent-pixel alpha bleed check (zero unexpected opaque pixels where src alpha==0)
            bleed = int(((sa == 0) & (da > 8)).sum())
            if bleed > 0:
                bleed_count += 1
                qc_summary["failures"].append(f"{name}[{i:02d}] alpha bleed px={bleed}")

            if psnr < 32.0:
                qc_summary["failures"].append(f"{name}[{i:02d}] low PSNR={psnr:.2f}dB")

            frame_qc.append({
                "i": i,
                "psnr": round(psnr, 2),
                "maxAlphaDiff": a_diff,
                "area": area,
                "botY": bot_y + y0,
                "gErr": g_err,
                "borderMaxA": border_max_a,
            })

        render_qc_sheet(name, dec_frames, local_cx, local_cy, local_ground_y, grounded_set, QC_DIR / f"qc-{name}.png")

        ram_mb = round((atlas_w * atlas_h * 4) / (1024 * 1024), 2)
        manifest["atlases"][name] = {
            "src": f"assets/cat-atlas-{name}.webp",
            "priority": cfg["priority"],
            "count": n,
            "cols": cols,
            "rows": rows,
            "cellW": cw,
            "cellH": ch,
            "atlasW": atlas_w,
            "atlasH": atlas_h,
            "cropX": x0,
            "cropY": y0,
            "ax": round((REF_CX - x0) / cw, 6),
            "ay": round((REF_CY - y0) / ch, 6),
            "bytes": file_bytes,
            "delays": delays,
        }
        qc_summary["totalFrames"] += n
        qc_summary["totalBytes"] += file_bytes
        qc_summary["actions"][name] = {
            "frames": n,
            "bytes": file_bytes,
            "kb": round(file_bytes / 1024, 1),
            "atlas": f"{atlas_w}x{atlas_h}",
            "cell": f"{cw}x{ch}",
            "grid": f"{cols}x{rows}",
            "ramMB": ram_mb,
            "minPsnr": round(min_psnr, 2),
            "maxAlphaDiff": max_alpha_diff,
            "clipFrames": clip_count,
            "bleedFrames": bleed_count,
            "maxGroundErr": ground_err_max,
            "perFrame": frame_qc,
        }
        print(
            f"[OK] {name:6s} | {n:2d}f | {cols}x{rows} ({cw}x{ch} -> {atlas_w}x{atlas_h}) | "
            f"{file_bytes/1024:6.1f} KB | RAM {ram_mb:4.1f} MB | "
            f"minPSNR={min_psnr:.2f}dB | aDiff={max_alpha_diff} | clip={clip_count} | gErr={ground_err_max}"
        )

    (ASSETS / "cat-atlases.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (QC_DIR / "qc-report.json").write_text(json.dumps(qc_summary, indent=2), encoding="utf-8")
    print(
        f"\nTOTAL: {qc_summary['totalFrames']} frames | "
        f"{qc_summary['totalBytes']/1024:.1f} KB ({qc_summary['totalBytes']/(1024*1024):.2f} MB) | "
        f"QC failures: {len(qc_summary['failures'])}"
    )
    if qc_summary["failures"]:
        for fail in qc_summary["failures"]:
            print("  FAIL:", fail)


if __name__ == "__main__":
    pack_all()
