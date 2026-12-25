#!/usr/bin/env python3
"""Normalize volume and pivot alignment for assets/cat-forge-atlas.webp (36 frames, 6x6, 500x460).

Operations (without regenerating art):
  1. Backup original assets/cat-forge-atlas.webp to docs/backup/cat-forge-atlas-36f-pre-normalize.webp
     (created once so reruns never clobber the pre-normalization backup).
  2. Measure each frame's main cat body mask (largest connected component at alpha >= 128),
     excluding detached FX (sparkles, dizzy swirls, sweat/motion lines) from volume/pivot math
     while transforming the entire frame uniformly so FX stay locked to the cat.
  3. Normalize main cat body opaque area (volume) to TARGET_AREA = 45500 px using
     premultiplied-alpha Lanczos resampling (zero edge halo).
  4. Align air flip frames [24..31] body center of mass to cell center (250.0, 230.0).
  5. Align ground frames [0..23, 32..35] feet bottom (body_maxY) to y=444 and horizontal
     body center of mass to x=250.0 (preserving bottom-center stance without tail-swing jitter).
  6. Save WebP and re-verify decoded WebP pixels; render dark + courtyard contact sheets.
"""

from __future__ import annotations

import argparse
import shutil
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

REPO_ROOT = Path(__file__).resolve().parents[2]
ATLAS_PATH = REPO_ROOT / "assets" / "cat-forge-atlas.webp"
BACKUP_PATH = REPO_ROOT / "docs" / "backup" / "cat-forge-atlas-36f-pre-normalize.webp"
CONTACT_DARK_PATH = REPO_ROOT / "docs" / "contact-cat-36f-dark.png"
CONTACT_YARD_PATH = REPO_ROOT / "docs" / "contact-cat-36f-courtyard.png"

COLS = 6
ROWS = 6
CELL_W = 500
CELL_H = 460
AIR_FRAMES = set(range(24, 32))

TARGET_AREA = 45500.0
TARGET_CX = 250.0
TARGET_AIR_CY = 230.0
TARGET_GROUND_Y = 444

ALPHA_SOLID = 128
ALPHA_CLEAN_FLOOR = 8

POSE_NAMES = [
    "ready", "ready_mid_down", "crouch", "charge_wiggle_alt", "crouch+puff", "sit_transition",
    "lick A", "lick_mid", "lick B", "lick_to_happy", "happy A", "happy B",
    "sleep_liedown", "sleep curl", "sleep loaf", "sleep_roll_A", "sleep_roll_B", "sleep belly",
    "stretch_start", "stretch yawn", "stretch_recover", "stand serious", "stand_to_crouch", "takeoff_push",
    "flip_000 (0°)", "flip_045 (45°)", "flip_090 (90°)", "flip_135 (135°)",
    "flip_180 (180°)", "flip_225 (225°)", "flip_270 (270°)", "flip_315 (315°)",
    "land_absorb", "land_stagger", "success", "fail sprawl",
]


def measure_cell(cell_rgba: np.ndarray) -> dict:
    a = cell_rgba[..., 3]
    mask = a >= ALPHA_SOLID
    lbl, n = ndimage.label(mask)
    if n == 0:
        return {"empty": True}
    counts = np.bincount(lbl.ravel())
    counts[0] = 0
    best = int(counts.argmax())
    body = lbl == best
    bys, bxs = np.where(body)
    ys, xs = np.where(a >= 16)

    # Body-only bright semi-transparent halo check
    body_dil = ndimage.binary_dilation(body, iterations=2)
    edge = body_dil & (a >= 16) & (a < 220)
    rgb = cell_rgba[..., :3]
    bright_edge = edge & (rgb.min(axis=-1) > 200)
    halo_pct = 100.0 * float(bright_edge.sum()) / max(1, int(edge.sum()))

    return {
        "empty": False,
        "body_area": int(body.sum()),
        "all_area": int(mask.sum()),
        "com_x": float(bxs.mean()),
        "com_y": float(bys.mean()),
        "body_bbox": (int(bxs.min()), int(bys.min()), int(bxs.max()), int(bys.max())),
        "all_bbox": (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())) if len(xs) else (0, 0, 0, 0),
        "body_max_y": int(bys.max()),
        "halo_pct": halo_pct,
    }


def transform_cell_premul(
    cell_rgba: np.ndarray,
    scale: float,
    src_anchor_x: float,
    src_anchor_y: float,
    dst_anchor_x: float,
    dst_anchor_y: float,
) -> np.ndarray:
    """Scale and shift RGBA cell cleanly using premultiplied-alpha Lanczos/bicubic resampling."""
    h, w = cell_rgba.shape[:2]
    arr = cell_rgba.astype(np.float32)
    alpha = arr[..., 3:4] / 255.0
    premul = np.concatenate([arr[..., :3] * alpha, arr[..., 3:4]], axis=-1)

    # Map output (x_out, y_out) -> input (x_in, y_in):
    # x_in = (x_out - dst_anchor_x) / scale + src_anchor_x
    inv_s = 1.0 / scale
    tx = src_anchor_x - dst_anchor_x * inv_s
    ty = src_anchor_y - dst_anchor_y * inv_s
    coeffs = (inv_s, 0.0, tx, 0.0, inv_s, ty)

    out_channels = []
    for ch_idx in range(4):
        ch_img = Image.fromarray(premul[..., ch_idx], mode="F")
        warped = ch_img.transform(
            (w, h),
            Image.Transform.AFFINE,
            coeffs,
            resample=Image.Resampling.BICUBIC,
        )
        out_channels.append(np.asarray(warped, dtype=np.float32))

    out_premul = np.stack(out_channels, axis=-1)
    out_a = np.clip(out_premul[..., 3], 0.0, 255.0)
    out_rgb = np.zeros((h, w, 3), dtype=np.float32)
    nz = out_a > 0.5
    out_rgb[nz] = np.clip(out_premul[..., :3][nz] * (255.0 / out_a[nz, None]), 0.0, 255.0)

    out_a_u8 = np.rint(out_a).astype(np.uint8)
    out_rgb_u8 = np.rint(out_rgb).astype(np.uint8)
    # Zero out faint ringing/dust alpha
    dust = out_a_u8 < ALPHA_CLEAN_FLOOR
    out_a_u8[dust] = 0
    out_rgb_u8[dust] = 0
    return np.dstack([out_rgb_u8, out_a_u8])


def correct_cell(idx: int, cell_rgba: np.ndarray) -> tuple[np.ndarray, bool, float]:
    """Normalize body volume and align pivot. Returns (new_cell, modified, final_scale)."""
    m0 = measure_cell(cell_rgba)
    if m0["empty"]:
        return cell_rgba.copy(), False, 1.0

    is_air = idx in AIR_FRAMES
    scale = (TARGET_AREA / float(m0["body_area"])) ** 0.5

    area_err_pct = abs(m0["body_area"] - TARGET_AREA) / TARGET_AREA * 100.0
    dx_err = abs(m0["com_x"] - TARGET_CX)
    dy_err = abs(m0["com_y"] - TARGET_AIR_CY) if is_air else abs(m0["body_max_y"] - TARGET_GROUND_Y)

    # Keep already-locked cells bit-exact to avoid unnecessary generational resampling
    if area_err_pct <= 0.35 and dx_err <= 0.5 and dy_err <= (0.5 if is_air else 0):
        cleaned = cell_rgba.copy()
        dust = cleaned[..., 3] < ALPHA_CLEAN_FLOOR
        if dust.any():
            cleaned[dust] = 0
        return cleaned, False, 1.0

    # Iterative refinement from original source pixels (never double-resamples!)
    cur_scale = scale
    src_ax = m0["com_x"]
    src_ay = m0["com_y"] if is_air else float(m0["body_max_y"])
    dst_ax = TARGET_CX
    dst_ay = TARGET_AIR_CY if is_air else float(TARGET_GROUND_Y)

    best_cell = None
    for _ in range(3):
        cand = transform_cell_premul(cell_rgba, cur_scale, src_ax, src_ay, dst_ax, dst_ay)
        mc = measure_cell(cand)
        if mc["empty"]:
            break
        best_cell = cand

        # Fine-tune scale & destination anchor in one direct pass from original pixels
        s_adj = (TARGET_AREA / float(mc["body_area"])) ** 0.5
        err_x = TARGET_CX - mc["com_x"]
        err_y = (TARGET_AIR_CY - mc["com_y"]) if is_air else float(TARGET_GROUND_Y - mc["body_max_y"])

        if abs(mc["body_area"] - TARGET_AREA) / TARGET_AREA <= 0.0025 and abs(err_x) <= 0.25 and abs(err_y) <= (0.25 if is_air else 0):
            break

        cur_scale *= s_adj
        dst_ax += err_x
        dst_ay += err_y

    return best_cell if best_cell is not None else cell_rgba.copy(), True, cur_scale


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in (
        "C:/Windows/Fonts/consola.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeui.ttf",
    ):
        if Path(candidate).exists():
            return ImageFont.truetype(candidate, size)
    return ImageFont.load_default()


def render_contact_sheet(atlas_rgba: np.ndarray, metrics: list[dict], theme: str, out_path: Path) -> None:
    header_h = 44
    w, h = COLS * CELL_W, ROWS * CELL_H + header_h
    if theme == "dark":
        bg_top = (30, 58, 95, 255)
        bg_ground = (30, 58, 95, 255)
        grid_col = (56, 94, 138, 255)
        title_txt = "cat-forge-atlas.webp (3000x2760, 6x6, 36f, 500x460) — Dark #1e3a5f | Cyan: x=250 | Red: y=444 ground | Gold: y=230 air"
        label_col = (226, 238, 250, 255)
        sub_col = (165, 196, 224, 255)
    else:
        bg_top = (122, 184, 230, 255)
        bg_ground = (196, 174, 146, 255)
        grid_col = (94, 132, 168, 255)
        title_txt = "cat-forge-atlas.webp (3000x2760, 6x6, 36f, 500x460) — Courtyard Tone | Cyan: x=250 | Red: y=444 ground | Gold: y=230 air"
        label_col = (25, 38, 52, 255)
        sub_col = (52, 70, 90, 255)

    canvas = Image.new("RGBA", (w, h), bg_top)
    draw = ImageDraw.Draw(canvas)

    # Header bar
    draw.rectangle([0, 0, w, header_h], fill=(16, 32, 52, 255))
    font_hdr = load_font(18)
    font_lbl = load_font(14)
    font_sub = load_font(12)
    draw.text((16, 11), title_txt, fill=(235, 245, 255, 255), font=font_hdr)

    for idx in range(COLS * ROWS):
        r, c = divmod(idx, COLS)
        ox, oy = c * CELL_W, header_h + r * CELL_H
        is_air = idx in AIR_FRAMES

        if theme == "courtyard" and not is_air:
            draw.rectangle([ox, oy + TARGET_GROUND_Y - 70, ox + CELL_W, oy + CELL_H], fill=bg_ground)

        # Guides
        draw.line([(ox + int(TARGET_CX), oy), (ox + int(TARGET_CX), oy + CELL_H)], fill=(0, 220, 255, 170), width=1)
        if is_air:
            draw.line([(ox, oy + int(TARGET_AIR_CY)), (ox + CELL_W, oy + int(TARGET_AIR_CY))], fill=(255, 210, 40, 200), width=1)
        else:
            draw.line([(ox, oy + TARGET_GROUND_Y), (ox + CELL_W, oy + TARGET_GROUND_Y)], fill=(255, 72, 72, 220), width=2)

        # Composite sprite
        cell_img = Image.fromarray(atlas_rgba[r * CELL_H:(r + 1) * CELL_H, c * CELL_W:(c + 1) * CELL_W], mode="RGBA")
        canvas.alpha_composite(cell_img, dest=(ox, oy))

        # Cell border
        draw.rectangle([ox, oy, ox + CELL_W - 1, oy + CELL_H - 1], outline=grid_col, width=1)

        # Metrics overlay
        m = metrics[idx]
        draw.text((ox + 10, oy + 8), f"[{idx:02d}] {POSE_NAMES[idx]}", fill=label_col, font=font_lbl)
        sub = f"A:{m['body_area']} CoM:({m['com_x']:.1f},{m['com_y']:.1f}) Y:{m['body_max_y']}"
        draw.text((ox + 10, oy + 26), sub, fill=sub_col, font=font_sub)

        # Pass/warn badge
        ok_area = abs(m["body_area"] - TARGET_AREA) / TARGET_AREA <= 0.005
        ok_x = abs(m["com_x"] - TARGET_CX) <= 0.8
        ok_y = (abs(m["com_y"] - TARGET_AIR_CY) <= 0.8) if is_air else (m["body_max_y"] == TARGET_GROUND_Y)
        ok = ok_area and ok_x and ok_y
        badge_bg = (30, 145, 92, 230) if ok else (210, 60, 60, 240)
        badge_txt = "OK" if ok else "CHK"
        draw.rectangle([ox + CELL_W - 48, oy + 8, ox + CELL_W - 10, oy + 26], fill=badge_bg)
        draw.text((ox + CELL_W - 40, oy + 10), badge_txt, fill=(255, 255, 255, 255), font=font_sub)

    canvas.convert("RGB").save(out_path, optimize=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--from-backup", action="store_true", help="Read source atlas from pre-normalize backup")
    args = parser.parse_args()

    BACKUP_PATH.parent.mkdir(parents=True, exist_ok=True)
    if not BACKUP_PATH.exists():
        shutil.copy2(ATLAS_PATH, BACKUP_PATH)
        print(f"Backed up original atlas -> {BACKUP_PATH.relative_to(REPO_ROOT)}")
    else:
        print(f"Backup already exists -> {BACKUP_PATH.relative_to(REPO_ROOT)}")

    src_path = BACKUP_PATH if args.from_backup else ATLAS_PATH
    im = Image.open(src_path).convert("RGBA")
    if im.size != (COLS * CELL_W, ROWS * CELL_H):
        raise ValueError(f"Unexpected atlas size {im.size}, expected {(COLS * CELL_W, ROWS * CELL_H)}")

    src_arr = np.array(im)
    out_arr = np.zeros_like(src_arr)

    before_metrics = []
    modified_frames = []
    for idx in range(COLS * ROWS):
        r, c = divmod(idx, COLS)
        cell = src_arr[r * CELL_H:(r + 1) * CELL_H, c * CELL_W:(c + 1) * CELL_W]
        before_metrics.append(measure_cell(cell))
        new_cell, mod, sc = correct_cell(idx, cell)
        out_arr[r * CELL_H:(r + 1) * CELL_H, c * CELL_W:(c + 1) * CELL_W] = new_cell
        if mod:
            modified_frames.append((idx, sc))

    # Save WebP (high quality alpha)
    out_img = Image.fromarray(out_arr, mode="RGBA")
    out_img.save(ATLAS_PATH, format="WEBP", quality=95, method=6)

    # Re-load actual encoded WebP for true on-disk QC
    verify_arr = np.array(Image.open(ATLAS_PATH).convert("RGBA"))
    after_metrics = []
    qc_issues = []
    for idx in range(COLS * ROWS):
        r, c = divmod(idx, COLS)
        cell = verify_arr[r * CELL_H:(r + 1) * CELL_H, c * CELL_W:(c + 1) * CELL_W]
        m = measure_cell(cell)
        after_metrics.append(m)
        is_air = idx in AIR_FRAMES
        area_pct = (m["body_area"] - TARGET_AREA) / TARGET_AREA * 100.0
        dx = m["com_x"] - TARGET_CX
        dy = (m["com_y"] - TARGET_AIR_CY) if is_air else float(m["body_max_y"] - TARGET_GROUND_Y)
        x0, y0, x1, y1 = m["all_bbox"]
        clip = (x0 <= 1 or y0 <= 1 or x1 >= CELL_W - 2 or y1 >= CELL_H - 2)
        if abs(area_pct) > 0.5 or abs(dx) > 0.8 or abs(dy) > (0.8 if is_air else 0.0) or clip:
            qc_issues.append((idx, POSE_NAMES[idx], area_pct, dx, dy, clip))

    render_contact_sheet(verify_arr, after_metrics, "dark", CONTACT_DARK_PATH)
    render_contact_sheet(verify_arr, after_metrics, "courtyard", CONTACT_YARD_PATH)

    b_areas = [m["body_area"] for m in before_metrics]
    a_areas = [m["body_area"] for m in after_metrics]
    print(f"Modified frames ({len(modified_frames)}): " + ", ".join(f"f{i:02d}({s:.4f}x)" for i, s in modified_frames))
    print(f"Before body_area: min={min(b_areas)}, max={max(b_areas)}, spread={max(b_areas)-min(b_areas)} px")
    print(f"After  body_area: min={min(a_areas)}, max={max(a_areas)}, spread={max(a_areas)-min(a_areas)} px (target={int(TARGET_AREA)})")
    air_dx = max(abs(after_metrics[i]["com_x"] - TARGET_CX) for i in AIR_FRAMES)
    air_dy = max(abs(after_metrics[i]["com_y"] - TARGET_AIR_CY) for i in AIR_FRAMES)
    gnd_dx = max(abs(after_metrics[i]["com_x"] - TARGET_CX) for i in range(36) if i not in AIR_FRAMES)
    gnd_y_bad = [i for i in range(36) if i not in AIR_FRAMES and after_metrics[i]["body_max_y"] != TARGET_GROUND_Y]
    print(f"Air [24-31] max |dCoM|: x={air_dx:.2f}px, y={air_dy:.2f}px")
    print(f"Ground max |dX|={gnd_dx:.2f}px, maxY!=444: {gnd_y_bad}")
    print(f"Atlas size: {ATLAS_PATH.stat().st_size:,} bytes")
    print(f"QC fails: {len(qc_issues)}")
    for item in qc_issues:
        print("  FAIL:", item)


if __name__ == "__main__":
    main()
