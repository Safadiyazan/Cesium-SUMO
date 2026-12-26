#!/usr/bin/env python3
"""Zero-dependency traffic-theory TomTom calibration & SUMO input generator.

Pure core:
- Continuous, monotonic piecewise Newell-Daganzo fundamental-diagram speed-to-demand heuristic
  with P10/P50/P90 critical-speed sensitivity bounds
- Spatial-grid indexed WGS84 polyline + heading lane matching with confidence abstention
  and rejection-cause taxonomy (default: heading-gated polylines only)
- Deterministic spatial holdout splitter (zero in-sample calibration leakage)
- Symmetric lane-level calibration scorecard (RMSE/CI95, MAE/SE, WAPE, MAPE+mapeLanes,
  signed bias P10/P50/P90, confidence-error correlation, by-regime breakdown)
- Safe `.net.xml(.gz)` parser (XXE + decompression-bomb guard) & single-pass edge extraction
- SUMO edge-weight (.src/.dst/.via.xml) & additional speed/closure emitters

Thin I/O adapter:
- Stratified corridor probe selection (motorized lanes, >= 150m spacing, bounded count)
- Bounded TomTom Flow Segment Data API fetcher (byte cap, total deadline, 401/403/429 fail-fast,
  secret redaction, JSON snapshot)
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Optional
from xml.sax.saxutils import quoteattr

WGS84_A = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
DEG_TO_RAD = math.pi / 180.0
RAD_TO_DEG = 180.0 / math.pi

DEFAULT_MIN_CONFIDENCE = 0.5
DEFAULT_MAX_DIST_M = 25.0
DEFAULT_MIN_COS_HEADING = 0.70
CLOSURE_MIN_CONFIDENCE = 0.80
SPEED_OVERRIDE_MIN_CONFIDENCE = 0.60

MAX_PROBES = 60
MAX_RESPONSE_BYTES = 512 * 1024
MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024
MAX_NET_XML_BYTES = 64 * 1024 * 1024
DEFAULT_TOTAL_DEADLINE_SEC = 45.0
GRID_CELL_M = 50.0
MAX_SEG_CELLS = 256
SPATIAL_HOLDOUT_BUFFER_DEG = 0.0012  # ~130m spatial exclusion buffer around train segments


def _is_finite_num(v: object) -> bool:
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        return False
    try:
        return math.isfinite(float(v))
    except OverflowError:
        return False


def _redact_secret(msg: str) -> str:
    msg = re.sub(r"((?:access_token|token|key)[\"']?(?:\s*[=:]\s*|%3D)[\"']?)[^&\s\"')]+", r"\1[REDACTED]", msg, flags=re.I)
    msg = re.sub(r"(Bearer\s+)[A-Za-z0-9._~+/=-]+", r"\1[REDACTED]", msg, flags=re.I)
    return msg


def _normalize_confidence(raw: object) -> Optional[float]:
    if not _is_finite_num(raw):
        return None
    val = float(raw)  # type: ignore[arg-type]
    if 0.0 <= val <= 1.0:
        return val
    # Only accept unambiguous integer percentage scale (2..100)
    if 2.0 <= val <= 100.0 and val == int(val):
        return val / 100.0
    return None


def _wgs84_radii(lat_deg: float) -> tuple[float, float]:
    sin_lat = math.sin(lat_deg * DEG_TO_RAD)
    w = 1.0 - WGS84_E2 * sin_lat * sin_lat
    sqrt_w = math.sqrt(w)
    rn = WGS84_A / sqrt_w
    rm = (WGS84_A * (1.0 - WGS84_E2)) / (w * sqrt_w)
    return rm, rn


def lonlat_to_meters(
    lon: float,
    lat: float,
    origin_lon: float,
    origin_lat: float,
) -> tuple[float, float]:
    rm, rn = _wgs84_radii(origin_lat)
    cos_lat = max(1e-6, math.cos(origin_lat * DEG_TO_RAD))
    dx = (lon - origin_lon) * DEG_TO_RAD * rn * cos_lat
    dy = (lat - origin_lat) * DEG_TO_RAD * rm
    return dx, dy


def meters_to_lonlat(
    dx: float,
    dy: float,
    origin_lon: float,
    origin_lat: float,
) -> tuple[float, float]:
    rm, rn = _wgs84_radii(origin_lat)
    cos_lat = max(1e-6, math.cos(origin_lat * DEG_TO_RAD))
    lon = origin_lon + (dx / (rn * cos_lat)) * RAD_TO_DEG
    lat = origin_lat + (dy / rm) * RAD_TO_DEG
    return lon, lat


def _fd_eval(sr: float, crit: float) -> tuple[float, float, str]:
    """Evaluate continuous, strictly monotonic piecewise speed-to-demand curve.

    - Free-flow (sr >= 0.90): u=(1.15-sr)/0.25 -> density [0.08, 0.28], demand [0.75, 0.95]
    - Transition (crit <= sr < 0.90): density (0.28, 0.40], demand (0.95, 1.10]
    - Congested (sr < crit): Triangular Newell-Daganzo wave ratio w = 0.40*crit/0.60,
      density_ratio = min(1.0, w / (sr + w)) (meets 0.40 continuously at sr=crit),
      demand_factor = 1.10 + 0.55 * depth (range (1.10, 1.65])
    """
    if sr >= 0.90:
        u = (1.15 - sr) / 0.25
        density_ratio = 0.08 + 0.20 * u
        demand_factor = 0.75 + 0.20 * u
        return density_ratio, demand_factor, "free_flow"
    if sr >= crit:
        t = (0.90 - sr) / max(1e-6, 0.90 - crit)
        density_ratio = 0.28 + 0.12 * t
        demand_factor = 0.95 + 0.15 * t
        return density_ratio, demand_factor, "transition"
    w = (0.40 * crit) / 0.60
    density_ratio = min(1.0, w / max(1e-6, sr + w))
    depth = max(0.0, min(1.0, (density_ratio - 0.40) / 0.60))
    demand_factor = 1.10 + 0.55 * depth
    return density_ratio, demand_factor, "congested"


def speed_ratio_to_demand(
    obs_speed_kmh: float,
    free_flow_kmh: float,
    critical_speed_ratio: float = 0.82,
) -> dict[str, object]:
    """Invert a continuous Newell-Daganzo piecewise speed-to-demand heuristic.

    Returns point estimates plus `demandFactorRange` (`p10`, `p50`, `p90`) across
    sensitivity band `critical_speed_ratio in (0.76, crit, 0.88)`.
    """
    if not _is_finite_num(obs_speed_kmh) or not _is_finite_num(free_flow_kmh):
        return {
            "speedRatio": 1.0,
            "densityRatio": 0.25,
            "regime": "free_flow",
            "demandFactor": 1.0,
            "demandFactorRange": {"p10": 1.0, "p50": 1.0, "p90": 1.0},
        }
    obs_v = float(obs_speed_kmh)
    ff_v = float(free_flow_kmh)
    if obs_v < 0.0 or ff_v <= 0.0:
        return {
            "speedRatio": 1.0,
            "densityRatio": 0.25,
            "regime": "free_flow",
            "demandFactor": 1.0,
            "demandFactorRange": {"p10": 1.0, "p50": 1.0, "p90": 1.0},
        }

    sr = max(0.05, min(1.15, obs_v / ff_v))
    crit = max(0.55, min(0.89, float(critical_speed_ratio) if _is_finite_num(critical_speed_ratio) else 0.82))
    density_ratio, demand_factor, regime = _fd_eval(sr, crit)
    sweep = sorted(_fd_eval(sr, c)[1] for c in (0.76, crit, 0.88))

    return {
        "speedRatio": round(sr, 4),
        "densityRatio": round(max(0.05, min(1.0, density_ratio)), 4),
        "regime": regime,
        "demandFactor": round(max(0.35, min(1.65, demand_factor)), 4),
        "demandFactorRange": {
            "p10": round(max(0.35, min(1.65, sweep[0])), 4),
            "p50": round(max(0.35, min(1.65, sweep[1])), 4),
            "p90": round(max(0.35, min(1.65, sweep[2])), 4),
        },
    }


def _segment_points(seg: dict[str, object]) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    coords = seg.get("coordinates")
    if isinstance(coords, list):
        for pt in coords:
            if isinstance(pt, dict) and _is_finite_num(pt.get("latitude")) and _is_finite_num(pt.get("longitude")):
                pts.append((float(pt["latitude"]), float(pt["longitude"])))  # type: ignore[arg-type]
    if not pts and _is_finite_num(seg.get("lat")) and _is_finite_num(seg.get("lon")):
        pts.append((float(seg["lat"]), float(seg["lon"])))  # type: ignore[arg-type]
    return pts


def _segment_centroid(seg: dict[str, object]) -> tuple[float, float]:
    pts = _segment_points(seg)
    if not pts:
        return (0.0, 0.0)
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def _segment_hash_key(seg: dict[str, object]) -> int:
    pts = _segment_points(seg)
    parts: list[str] = []
    if pts:
        for i in (0, len(pts) // 2, len(pts) - 1):
            parts.append(f"{pts[i][0]:.5f},{pts[i][1]:.5f}")
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") % 10_000


def split_tomtom_segments(
    segments: list[dict[str, object]],
    holdout_fraction: float = 0.25,
    *,
    buffer_deg: float = SPATIAL_HOLDOUT_BUFFER_DEG,
) -> tuple[list[dict[str, object]], list[dict[str, object]], str]:
    """Split segments into spatially separated train/eval sets with a buffer zone against overlap leakage."""
    if len(segments) < 4 or not _is_finite_num(holdout_fraction) or float(holdout_fraction) <= 0.0:
        print(
            f"[warn] TomTom holdout fallback to in_sample (segments={len(segments)}, holdout_fraction={holdout_fraction}).",
            file=sys.stderr,
        )
        return list(segments), list(segments), "in_sample"

    frac = max(0.05, min(0.5, float(holdout_fraction)))
    centroids = [_segment_centroid(seg) for seg in segments]
    lats = [c[0] for c in centroids]
    lons = [c[1] for c in centroids]
    lat_span = (max(lats) - min(lats)) if lats else 0.0
    lon_span = (max(lons) - min(lons)) if lons else 0.0
    # Split along the dominant spatial axis so train and eval occupy contiguous geographic blocks
    axis = 1 if lon_span >= lat_span else 0
    order = sorted(
        range(len(segments)),
        key=lambda i: (centroids[i][axis], _segment_hash_key(segments[i]), i),
    )
    k = max(1, min(len(segments) - 1, round(len(segments) * frac)))
    train_idxs = order[:-k]
    candidate_eval_idxs = order[-k:]

    # Exclude eval segments whose vertices/midpoints come within buffer_deg (~130m) of any train vertex
    train_pts: list[tuple[float, float]] = []
    for ti in train_idxs:
        train_pts.extend(_segment_points(segments[ti]))
    buf = max(0.0, float(buffer_deg)) if _is_finite_num(buffer_deg) else 0.0
    buf_sq = buf * buf
    eval_idxs: list[int] = []
    if buf > 0.0 and train_pts:
        for ei in candidate_eval_idxs:
            epts = _segment_points(segments[ei])
            near = False
            for elat, elon in epts:
                for tlat, tlon in train_pts:
                    dlat = elat - tlat
                    dlon = elon - tlon
                    if (dlat * dlat + dlon * dlon) < buf_sq:
                        near = True
                        break
                if near:
                    break
            if not near:
                eval_idxs.append(ei)
    else:
        eval_idxs = candidate_eval_idxs

    if not eval_idxs:
        # Fallback: relax buffer to contiguous block split (still zero exact-segment sharing)
        print(
            "[warn] Spatial holdout buffer removed all eval segments; keeping unbuffered contiguous spatial block split.",
            file=sys.stderr,
        )
        eval_idxs = candidate_eval_idxs

    train_segs = [segments[i] for i in train_idxs]
    eval_segs = [segments[i] for i in eval_idxs]
    return train_segs, eval_segs, "spatial_holdout"


def _point_to_segment_dist_and_dir(
    px: float,
    py: float,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
) -> tuple[float, float, float]:
    vx = x1 - x0
    vy = y1 - y0
    seg_len_sq = vx * vx + vy * vy
    if seg_len_sq < 1e-8:
        return math.hypot(px - x0, py - y0), 0.0, 0.0
    t = max(0.0, min(1.0, ((px - x0) * vx + (py - y0) * vy) / seg_len_sq))
    cx = x0 + t * vx
    cy = y0 + t * vy
    seg_len = math.sqrt(seg_len_sq)
    return math.hypot(px - cx, py - cy), vx / seg_len, vy / seg_len


def _lane_midpoint_and_dir(pts: list[object]) -> Optional[tuple[float, float, float, float]]:
    if len(pts) < 4:
        return None
    coords: list[float] = []
    for v in pts:
        if not _is_finite_num(v):
            return None
        coords.append(float(v))  # type: ignore[arg-type]
    n_pts = len(coords) // 2
    if n_pts < 2:
        return None
    total_len = 0.0
    seg_lens: list[float] = []
    for i in range(n_pts - 1):
        d = math.hypot(coords[(i + 1) * 2] - coords[i * 2], coords[(i + 1) * 2 + 1] - coords[i * 2 + 1])
        seg_lens.append(d)
        total_len += d
    if total_len < 1e-4:
        return None
    half = total_len * 0.5
    acc = 0.0
    for i, d in enumerate(seg_lens):
        if acc + d >= half or i == len(seg_lens) - 1:
            frac = (half - acc) / max(1e-6, d) if d > 0 else 0.0
            frac = max(0.0, min(1.0, frac))
            x0, y0 = coords[i * 2], coords[i * 2 + 1]
            x1, y1 = coords[(i + 1) * 2], coords[(i + 1) * 2 + 1]
            ux = (x1 - x0) / max(1e-6, d)
            uy = (y1 - y0) / max(1e-6, d)
            return x0 + frac * (x1 - x0), y0 + frac * (y1 - y0), ux, uy
        acc += d
    return None


def _probe_to_local_segments(
    probe: dict[str, object],
    origin_lon: float,
    origin_lat: float,
) -> list[tuple[float, float, float, float]]:
    raw_coords = probe.get("coordinates")
    local_pts: list[tuple[float, float]] = []
    if isinstance(raw_coords, list):
        for pt in raw_coords:
            if not isinstance(pt, dict):
                continue
            lat = pt.get("latitude")
            lon = pt.get("longitude")
            if _is_finite_num(lat) and _is_finite_num(lon):
                lat_f, lon_f = float(lat), float(lon)  # type: ignore[arg-type]
                if abs(lat_f) <= 90.0 and abs(lon_f) <= 180.0:
                    local_pts.append(lonlat_to_meters(lon_f, lat_f, origin_lon, origin_lat))
    if len(local_pts) >= 2:
        return [
            (local_pts[i][0], local_pts[i][1], local_pts[i + 1][0], local_pts[i + 1][1])
            for i in range(len(local_pts) - 1)
            if math.hypot(local_pts[i + 1][0] - local_pts[i][0], local_pts[i + 1][1] - local_pts[i][1]) > 0.1
        ]
    return []


def match_tomtom_to_lanes_detailed(
    lanes: list[dict[str, object]],
    probes: list[dict[str, object]],
    origin_lon: float,
    origin_lat: float,
    *,
    min_confidence: float = DEFAULT_MIN_CONFIDENCE,
    max_dist_m: float = DEFAULT_MAX_DIST_M,
    min_cos_heading: float = DEFAULT_MIN_COS_HEADING,
    allow_point_fallback: bool = False,
) -> tuple[dict[str, dict[str, object]], dict[str, int]]:
    """Map TomTom Flow Segment probes onto motorized SUMO lanes with a 50m spatial grid index."""
    rejections: dict[str, int] = {
        "invalidProbe": 0,
        "lowConfidence": 0,
        "noGeometry": 0,
        "nonMotorizedLane": 0,
        "outOfRangeDist": 0,
        "headingMismatch": 0,
    }
    if not _is_finite_num(origin_lon) or not _is_finite_num(origin_lat):
        return {}, rejections

    valid_probes: list[tuple[dict[str, object], list[tuple[float, float, float, float]], Optional[tuple[float, float]]]] = []
    for p in probes:
        if not isinstance(p, dict):
            rejections["invalidProbe"] += 1
            continue
        cur = p.get("currentSpeedKmh")
        ff = p.get("freeFlowSpeedKmh")
        if not _is_finite_num(cur) or not _is_finite_num(ff):
            rejections["invalidProbe"] += 1
            continue
        cur_f, ff_f = float(cur), float(ff)  # type: ignore[arg-type]
        if cur_f < 0.0 or ff_f <= 0.0:
            rejections["invalidProbe"] += 1
            continue
        norm_conf = _normalize_confidence(p.get("confidence"))
        if norm_conf is None:
            rejections["invalidProbe"] += 1
            continue
        if norm_conf < min_confidence:
            rejections["lowConfidence"] += 1
            continue

        segs = _probe_to_local_segments(p, origin_lon, origin_lat)
        mid_pt: Optional[tuple[float, float]] = None
        if allow_point_fallback:
            plat = p.get("lat")
            plon = p.get("lon")
            if _is_finite_num(plat) and _is_finite_num(plon):
                lat_f, lon_f = float(plat), float(plon)  # type: ignore[arg-type]
                if abs(lat_f) <= 90.0 and abs(lon_f) <= 180.0:
                    mid_pt = lonlat_to_meters(lon_f, lat_f, origin_lon, origin_lat)
        if not segs and mid_pt is None:
            rejections["noGeometry"] += 1
            continue
        clean_probe: dict[str, object] = {
            "currentSpeedKmh": cur_f,
            "freeFlowSpeedKmh": ff_f,
            "confidence": norm_conf,
            "roadClosure": p.get("roadClosure") is True,
        }
        valid_probes.append((clean_probe, segs, mid_pt))

    if not valid_probes:
        return {}, rejections

    # Build 50m spatial grid index mapping cell -> list of (probe_idx, seg_idx_or_-1)
    seg_grid: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for p_idx, (_, segs, mid_pt) in enumerate(valid_probes):
        if segs:
            for s_idx, (x0, y0, x1, y1) in enumerate(segs):
                cx0 = math.floor((min(x0, x1) - max_dist_m) / GRID_CELL_M)
                cx1 = math.floor((max(x0, x1) + max_dist_m) / GRID_CELL_M)
                cy0 = math.floor((min(y0, y1) - max_dist_m) / GRID_CELL_M)
                cy1 = math.floor((max(y0, y1) + max_dist_m) / GRID_CELL_M)
                if (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_SEG_CELLS:
                    rejections["invalidProbe"] += 1
                    continue
                for cx in range(cx0, cx1 + 1):
                    for cy in range(cy0, cy1 + 1):
                        seg_grid.setdefault((cx, cy), []).append((p_idx, s_idx))
        elif mid_pt is not None:
            mx_p, my_p = mid_pt
            cx0 = math.floor((mx_p - max_dist_m) / GRID_CELL_M)
            cx1 = math.floor((mx_p + max_dist_m) / GRID_CELL_M)
            cy0 = math.floor((my_p - max_dist_m) / GRID_CELL_M)
            cy1 = math.floor((my_p + max_dist_m) / GRID_CELL_M)
            for cx in range(cx0, cx1 + 1):
                for cy in range(cy0, cy1 + 1):
                    seg_grid.setdefault((cx, cy), []).append((p_idx, -1))

    matches: dict[str, dict[str, object]] = {}
    for lane in lanes:
        if lane.get("motorized") is False:
            rejections["nonMotorizedLane"] += 1
            continue
        lane_id = lane.get("id")
        pts = lane.get("pts")
        if not isinstance(lane_id, str) or not isinstance(pts, list):
            continue
        mid = _lane_midpoint_and_dir(pts)
        if mid is None:
            continue
        mx, my, lux, luy = mid
        cell_candidates = seg_grid.get((math.floor(mx / GRID_CELL_M), math.floor(my / GRID_CELL_M)))
        if not cell_candidates:
            rejections["outOfRangeDist"] += 1
            continue

        best_score = float("inf")
        best_obs: Optional[dict[str, object]] = None
        saw_near_dist = False
        saw_heading_reject = False

        # Group best segment distance per probe inside this cell
        probe_best: dict[int, tuple[float, float]] = {}
        point_best: dict[int, float] = {}
        for p_idx, s_idx in cell_candidates:
            _, segs, mid_pt = valid_probes[p_idx]
            if s_idx >= 0:
                x0, y0, x1, y1 = segs[s_idx]
                dist, sux, suy = _point_to_segment_dist_and_dir(mx, my, x0, y0, x1, y1)
                if dist > max_dist_m:
                    continue
                saw_near_dist = True
                cos_h = lux * sux + luy * suy
                if cos_h < min_cos_heading:
                    saw_heading_reject = True
                    continue
                prev = probe_best.get(p_idx)
                if prev is None or dist < prev[0]:
                    probe_best[p_idx] = (dist, cos_h)
            elif mid_pt is not None:
                dist = math.hypot(mx - mid_pt[0], my - mid_pt[1])
                if dist <= max_dist_m:
                    saw_near_dist = True
                    prev_d = point_best.get(p_idx)
                    if prev_d is None or dist < prev_d:
                        point_best[p_idx] = dist

        for p_idx, (best_d, best_cos) in probe_best.items():
            clean_probe = valid_probes[p_idx][0]
            conf = float(clean_probe["confidence"])  # type: ignore[arg-type]
            score = best_d - 4.0 * best_cos - 2.0 * conf
            if score < best_score:
                best_score = score
                obs_kmh = float(clean_probe["currentSpeedKmh"])  # type: ignore[arg-type]
                ff_kmh = float(clean_probe["freeFlowSpeedKmh"])  # type: ignore[arg-type]
                fd = speed_ratio_to_demand(obs_kmh, ff_kmh)
                best_obs = {
                    "obsSpeedMps": round(obs_kmh / 3.6, 3),
                    "obsFreeFlowMps": round(ff_kmh / 3.6, 3),
                    "obsConfidence": round(conf, 3),
                    "obsClosure": bool(clean_probe["roadClosure"]),
                    "demandFactor": float(fd["demandFactor"]),  # type: ignore[arg-type]
                    "regime": str(fd["regime"]),
                    "matchDistM": round(best_d, 2),
                }

        if best_obs is None and point_best:
            for p_idx, dist in point_best.items():
                clean_probe = valid_probes[p_idx][0]
                conf = float(clean_probe["confidence"])  # type: ignore[arg-type]
                score = dist - 2.0 * conf
                if score < best_score:
                    best_score = score
                    obs_kmh = float(clean_probe["currentSpeedKmh"])  # type: ignore[arg-type]
                    ff_kmh = float(clean_probe["freeFlowSpeedKmh"])  # type: ignore[arg-type]
                    fd = speed_ratio_to_demand(obs_kmh, ff_kmh)
                    best_obs = {
                        "obsSpeedMps": round(obs_kmh / 3.6, 3),
                        "obsFreeFlowMps": round(ff_kmh / 3.6, 3),
                        "obsConfidence": round(conf, 3),
                        "obsClosure": bool(clean_probe["roadClosure"]),
                        "demandFactor": float(fd["demandFactor"]),  # type: ignore[arg-type]
                        "regime": str(fd["regime"]),
                        "matchDistM": round(dist, 2),
                    }

        if best_obs is not None:
            matches[lane_id] = best_obs
        elif saw_near_dist and saw_heading_reject:
            rejections["headingMismatch"] += 1
        else:
            rejections["outOfRangeDist"] += 1

    return matches, rejections


def match_tomtom_to_lanes(
    lanes: list[dict[str, object]],
    probes: list[dict[str, object]],
    origin_lon: float,
    origin_lat: float,
    *,
    min_confidence: float = DEFAULT_MIN_CONFIDENCE,
    max_dist_m: float = DEFAULT_MAX_DIST_M,
    min_cos_heading: float = DEFAULT_MIN_COS_HEADING,
    allow_point_fallback: bool = False,
) -> dict[str, dict[str, object]]:
    matches, _ = match_tomtom_to_lanes_detailed(
        lanes,
        probes,
        origin_lon,
        origin_lat,
        min_confidence=min_confidence,
        max_dist_m=max_dist_m,
        min_cos_heading=min_cos_heading,
        allow_point_fallback=allow_point_fallback,
    )
    return matches


def _percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    idx = (p / 100.0) * (len(sorted_vals) - 1)
    lo = int(math.floor(idx))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = idx - lo
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * frac


def _pearson_corr(xs: list[float], ys: list[float]) -> Optional[float]:
    n = len(xs)
    if n < 3:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = sum((x - mx) ** 2 for x in xs)
    dy = sum((y - my) ** 2 for y in ys)
    if dx <= 1e-12 or dy <= 1e-12:
        return None
    return round(num / math.sqrt(dx * dy), 3)


def compute_calibration_summary(
    lanes: list[dict[str, object]],
    *,
    source: str,
    captured_at: str,
    probes_requested: int,
    probes_matched: int,
    min_confidence: float = DEFAULT_MIN_CONFIDENCE,
    split: str = "in_sample",
    rejection_counts: Optional[dict[str, int]] = None,
    half_run_drift_kmh: Optional[float] = None,
    half_run_abs_drift_kmh: Optional[float] = None,
    single_seed_warning: bool = True,
) -> dict[str, object]:
    """Compute symmetric lane-level error scorecard strictly over valid matched motorized active lanes."""
    total_lanes = len(lanes)
    motorized_total = sum(1 for l in lanes if l.get("motorized") is not False)
    abs_errs: list[float] = []
    signed_errs: list[float] = []
    sq_errs: list[float] = []
    pct_errs: list[float] = []
    obs_vals: list[float] = []
    sim_vals: list[float] = []
    conf_vals: list[float] = []
    cluster_sq: dict[tuple[float, float], list[float]] = {}
    regimes: dict[str, list[tuple[float, float]]] = {
        "free_flow": [],
        "transition": [],
        "congested": [],
        "unknown": [],
    }

    for lane in lanes:
        if lane.get("motorized") is False:
            continue
        if lane.get("obsClosure") is True:
            continue
        sim_mps = lane.get("simSpeedMps")
        obs_mps = lane.get("obsSpeedMps")
        conf = lane.get("obsConfidence")
        if not (_is_finite_num(sim_mps) and _is_finite_num(obs_mps) and _is_finite_num(conf)):
            continue
        sim_f = float(sim_mps)  # type: ignore[arg-type]
        obs_f = float(obs_mps)  # type: ignore[arg-type]
        conf_f = float(conf)  # type: ignore[arg-type]
        if sim_f < 0.0 or obs_f < 0.0 or conf_f < 0.0 or conf_f > 1.0 or conf_f < min_confidence:
            continue

        sim_kmh = sim_f * 3.6
        obs_kmh = obs_f * 3.6
        err = sim_kmh - obs_kmh
        abs_e = abs(err)
        sq_e = err * err
        abs_errs.append(abs_e)
        signed_errs.append(err)
        sq_errs.append(sq_e)
        if obs_kmh >= 2.0:
            pct_errs.append((abs_e / obs_kmh) * 100.0)
        obs_vals.append(obs_kmh)
        sim_vals.append(sim_kmh)
        conf_vals.append(conf_f)

        ff_mps = lane.get("obsFreeFlowMps")
        has_ff = _is_finite_num(ff_mps) and float(ff_mps) > 0.0  # type: ignore[arg-type]
        if has_ff:
            ff_f = float(ff_mps)  # type: ignore[arg-type]
            regime = str(speed_ratio_to_demand(obs_kmh, ff_f * 3.6)["regime"])
            ckey = (round(obs_f, 3), round(ff_f, 3))
        else:
            regime = "unknown"
            ckey = (round(obs_f, 3), -1.0)
        cluster_sq.setdefault(ckey, []).append(sq_e)
        regimes[regime].append((err, abs_e))

    n = len(abs_errs)
    abs_sorted = sorted(abs_errs)
    signed_sorted = sorted(signed_errs)
    rmse = math.sqrt(sum(sq_errs) / n) if n else 0.0
    mae = sum(abs_errs) / n if n else 0.0
    mape = sum(pct_errs) / len(pct_errs) if pct_errs else 0.0
    obs_sum = sum(obs_vals)
    wape = (sum(abs_errs) / obs_sum) * 100.0 if obs_sum > 0.0 else 0.0
    coverage = (n / motorized_total) * 100.0 if motorized_total > 0 else 0.0

    if n >= 2:
        var_abs = sum((e - mae) ** 2 for e in abs_errs) / (n - 1)
        mae_se = math.sqrt(var_abs / n)
    else:
        mae_se = 0.0

    clusters = [(sum(vals), len(vals)) for vals in cluster_sq.values()]
    n_clusters = len(clusters)
    if n_clusters >= 3:
        rng = random.Random(42)
        boot_rmses: list[float] = []
        for _ in range(1000):
            s = 0.0
            cnt = 0
            for _j in range(n_clusters):
                csum, clen = clusters[rng.randrange(n_clusters)]
                s += csum
                cnt += clen
            boot_rmses.append(math.sqrt(s / cnt) if cnt > 0 else 0.0)
        boot_rmses.sort()
        ci_low = _percentile(boot_rmses, 2.5)
        ci_high = _percentile(boot_rmses, 97.5)
    else:
        ci_low = rmse
        ci_high = rmse

    by_regime: dict[str, dict[str, float | int]] = {}
    for rk, items in regimes.items():
        rn = len(items)
        if rn == 0:
            by_regime[rk] = {"count": 0, "maeKmh": 0.0, "rmseKmh": 0.0, "meanBiasKmh": 0.0}
        else:
            r_mae = sum(a for _, a in items) / rn
            r_rmse = math.sqrt(sum(e * e for e, _ in items) / rn)
            r_bias = sum(e for e, _ in items) / rn
            by_regime[rk] = {
                "count": rn,
                "maeKmh": round(r_mae, 2),
                "rmseKmh": round(r_rmse, 2),
                "meanBiasKmh": round(r_bias, 2),
            }

    summary: dict[str, object] = {
        "source": source,
        "capturedAt": captured_at,
        "split": split,
        "matchedLanes": n,
        "motorizedLanes": motorized_total,
        "totalLanes": total_lanes,
        "coveragePct": round(coverage, 1),
        "probesRequested": max(0, int(probes_requested)),
        "probesMatched": max(0, int(probes_matched)),
        "rmseKmh": round(rmse, 2),
        "maeKmh": round(mae, 2),
        "p50ErrKmh": round(_percentile(abs_sorted, 50.0), 2),
        "p90ErrKmh": round(_percentile(abs_sorted, 90.0), 2),
        "mapePct": round(mape, 1),
        "mapeLanes": len(pct_errs),
        "wapePct": round(wape, 1),
        "biasP10Kmh": round(_percentile(signed_sorted, 10.0), 2),
        "biasP50Kmh": round(_percentile(signed_sorted, 50.0), 2),
        "biasP90Kmh": round(_percentile(signed_sorted, 90.0), 2),
        "maeSeKmh": round(mae_se, 2),
        "rmseCi95LowKmh": round(ci_low, 2),
        "rmseCi95HighKmh": round(ci_high, 2),
        "confErrorCorr": _pearson_corr(conf_vals, abs_errs),
        "meanObsKmh": round(obs_sum / n, 2) if n else 0.0,
        "meanSimKmh": round(sum(sim_vals) / n, 2) if n else 0.0,
        "meanConfidence": round(sum(conf_vals) / n, 3) if n else 0.0,
        "byRegime": by_regime,
        "singleSeedWarning": bool(single_seed_warning),
    }
    if rejection_counts is not None:
        summary["rejectionCounts"] = {k: int(v) for k, v in rejection_counts.items()}
    if half_run_drift_kmh is not None and _is_finite_num(half_run_drift_kmh):
        summary["halfRunDriftKmh"] = round(float(half_run_drift_kmh), 2)
    if half_run_abs_drift_kmh is not None and _is_finite_num(half_run_abs_drift_kmh):
        summary["halfRunAbsDriftKmh"] = round(float(half_run_abs_drift_kmh), 2)
    return summary


@dataclass
class NetEdgeMeta:
    lane_count: int
    lane_ids: list[str]
    osm_speed_mps: float


def extract_net_edges(net_path: Path) -> dict[str, NetEdgeMeta]:
    """Stream motorized edge metadata safely from `.net.xml(.gz)` using shared XXE/gzip guards."""
    script_dir = str(Path(__file__).resolve().parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    from sumo_to_sumoviz import _open_xml_safe, is_motorized_lane

    raw_fh, safe_stream = _open_xml_safe(net_path)
    edges: dict[str, NetEdgeMeta] = {}
    try:
        root: Optional[ET.Element] = None
        cur_eid: Optional[str] = None
        cur_lane_ids: list[str] = []
        cur_speeds: list[float] = []
        for event, elem in ET.iterparse(safe_stream, events=("start", "end")):
            if root is None and event == "start":
                root = elem
            tag = elem.tag.rsplit("}", 1)[-1]
            if event == "start" and tag == "edge":
                eid = elem.attrib.get("id", "")
                fn = elem.attrib.get("function", "")
                if eid and not eid.startswith(":") and fn not in ("internal", "crossing", "walkingarea"):
                    cur_eid = eid
                    cur_lane_ids = []
                    cur_speeds = []
                else:
                    cur_eid = None
            elif event == "end":
                if tag == "lane" and cur_eid is not None:
                    if is_motorized_lane(elem.attrib.get("allow", ""), elem.attrib.get("disallow", "")):
                        lid = elem.attrib.get("id", "")
                        if lid:
                            cur_lane_ids.append(lid)
                        try:
                            sp = float(elem.attrib.get("speed", "13.89"))
                            if math.isfinite(sp) and sp > 0.0:
                                cur_speeds.append(sp)
                        except ValueError:
                            pass
                    elem.clear()
                elif tag == "edge":
                    if cur_eid is not None and cur_lane_ids:
                        edges[cur_eid] = NetEdgeMeta(
                            lane_count=len(cur_lane_ids),
                            lane_ids=cur_lane_ids,
                            osm_speed_mps=sum(cur_speeds) / len(cur_speeds) if cur_speeds else 13.89,
                        )
                    cur_eid = None
                    cur_lane_ids = []
                    cur_speeds = []
                    elem.clear()
                    if root is not None:
                        root.clear()
    finally:
        raw_fh.close()
    return edges


def write_sumo_edge_weights(
    net_path: Path,
    lane_matches: dict[str, dict[str, object]],
    out_prefix: Path,
    *,
    edges: Optional[dict[str, NetEdgeMeta]] = None,
) -> tuple[Path, Path, Path]:
    """Write identical `.src.xml`, `.dst.xml`, and `.via.xml` weights for symmetric OD `randomTrips.py`."""
    edge_map = edges if edges is not None else extract_net_edges(net_path)
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', "<edgedata>", '  <interval id="tomtom" begin="0" end="86400">']

    for eid, meta in sorted(edge_map.items()):
        factors: list[float] = []
        closed = False
        for lid in meta.lane_ids:
            m = lane_matches.get(lid)
            if m is None:
                continue
            conf = float(m["obsConfidence"]) if _is_finite_num(m.get("obsConfidence")) else 0.0  # type: ignore[arg-type]
            if (m.get("obsClosure") is True) and conf >= CLOSURE_MIN_CONFIDENCE:
                closed = True
            if _is_finite_num(m.get("demandFactor")):
                factors.append(float(m["demandFactor"]))  # type: ignore[arg-type]
        if closed:
            weight = 0.0
        else:
            avg_factor = sum(factors) / len(factors) if factors else 1.0
            weight = max(0.05, meta.lane_count * avg_factor)
        lines.append(f'    <edge id={quoteattr(eid)} value="{weight:.3f}"/>')

    lines.extend(["  </interval>", "</edgedata>", ""])
    xml_text = "\n".join(lines)

    out_prefix.parent.mkdir(parents=True, exist_ok=True)
    src = Path(f"{out_prefix}.src.xml")
    dst = Path(f"{out_prefix}.dst.xml")
    via = Path(f"{out_prefix}.via.xml")
    for target in (src, dst, via):
        target.write_text(xml_text, encoding="utf-8")
    return src, dst, via


def write_tomtom_additional(
    net_path: Path,
    lane_matches: dict[str, dict[str, object]],
    out_add_path: Path,
    duration_sec: int = 3600,
    *,
    edges: Optional[dict[str, NetEdgeMeta]] = None,
) -> Path:
    """Write SUMO `<additional>` with prioritized variableSpeedSign overrides and closure rerouters."""
    edge_map = edges if edges is not None else extract_net_edges(net_path)
    lines = ['<?xml version="1.0" encoding="UTF-8"?>', "<additional>"]

    vss_entries: list[tuple[float, float, str, float]] = []
    closed_entries: list[tuple[float, str]] = []

    for eid, meta in sorted(edge_map.items()):
        osm_speed = meta.osm_speed_mps
        ff_samples: list[float] = []
        conf_samples: list[float] = []
        max_close_conf = 0.0
        is_closed = False
        for lid in meta.lane_ids:
            m = lane_matches.get(lid)
            if m is None:
                continue
            conf = float(m["obsConfidence"]) if _is_finite_num(m.get("obsConfidence")) else 0.0  # type: ignore[arg-type]
            if (m.get("obsClosure") is True) and conf >= CLOSURE_MIN_CONFIDENCE:
                is_closed = True
                max_close_conf = max(max_close_conf, conf)
            if conf >= SPEED_OVERRIDE_MIN_CONFIDENCE and _is_finite_num(m.get("obsFreeFlowMps")):
                ff = float(m["obsFreeFlowMps"])  # type: ignore[arg-type]
                if ff > 1.0:
                    ff_samples.append(ff)
                    conf_samples.append(conf)
        if is_closed:
            closed_entries.append((max_close_conf, eid))
        elif ff_samples:
            obs_ff = sum(ff_samples) / len(ff_samples)
            avg_conf = sum(conf_samples) / len(conf_samples)
            clamped = max(0.5 * osm_speed, min(1.35 * osm_speed, obs_ff))
            delta = abs(clamped - osm_speed)
            if delta >= 0.8:
                vss_entries.append((avg_conf, delta, eid, round(clamped, 2)))

    vss_entries.sort(key=lambda item: (item[0], item[1]), reverse=True)
    closed_entries.sort(key=lambda item: item[0], reverse=True)

    if len(vss_entries) > 200:
        print(f"[warn] Truncating variableSpeedSign overrides from {len(vss_entries)} to top 200 by confidence/delta.", file=sys.stderr)
    if len(closed_entries) > 50:
        print(f"[warn] Truncating closure rerouters from {len(closed_entries)} to top 50 by confidence.", file=sys.stderr)

    for idx, (_, _, eid, speed_mps) in enumerate(vss_entries[:200]):
        lanes_attr = " ".join(edge_map[eid].lane_ids)
        lines.append(f'  <variableSpeedSign id="tt_vss_{idx}" lanes={quoteattr(lanes_attr)}>')
        lines.append(f'    <step time="0" speed="{speed_mps:.2f}"/>')
        lines.append("  </variableSpeedSign>")

    top_closed = [eid for _, eid in closed_entries[:50]]
    if top_closed:
        edges_attr = " ".join(top_closed)
        lines.append(f'  <rerouter id="tt_closures" edges={quoteattr(edges_attr)}>')
        lines.append(f'    <interval begin="0" end="{max(60, int(duration_sec))}">')
        for eid in top_closed:
            lines.append(f"      <closingReroute id={quoteattr(eid)}/>")
        lines.append("    </interval>")
        lines.append("  </rerouter>")

    lines.extend(["</additional>", ""])
    out_add_path.parent.mkdir(parents=True, exist_ok=True)
    out_add_path.write_text("\n".join(lines), encoding="utf-8")
    return out_add_path


def select_stratified_probes(
    lanes: list[dict[str, object]],
    origin_lon: float,
    origin_lat: float,
    *,
    max_probes: int = 25,
    min_spacing_m: float = 150.0,
) -> list[dict[str, float]]:
    """Select spatially stratified WGS84 probe coordinates across motorized arterial lanes."""
    if not _is_finite_num(origin_lon) or not _is_finite_num(origin_lat):
        return []
    bounded_max = max(0, min(MAX_PROBES, int(max_probes)))
    if bounded_max == 0:
        return []

    candidates: list[tuple[float, float, float]] = []
    for lane in lanes:
        if lane.get("motorized") is False:
            continue
        pts = lane.get("pts")
        if not isinstance(pts, list) or len(pts) < 4:
            continue
        mid = _lane_midpoint_and_dir(pts)
        if mid is None:
            continue
        mx, my, _, _ = mid
        length_m = 0.0
        valid_len = True
        for i in range(0, len(pts) - 2, 2):
            if not (_is_finite_num(pts[i]) and _is_finite_num(pts[i + 1]) and _is_finite_num(pts[i + 2]) and _is_finite_num(pts[i + 3])):
                valid_len = False
                break
            length_m += math.hypot(float(pts[i + 2]) - float(pts[i]), float(pts[i + 3]) - float(pts[i + 1]))  # type: ignore[arg-type]
        if not valid_len:
            continue
        raw_spd = lane.get("speedLimit")
        spd = float(raw_spd) if (_is_finite_num(raw_spd) and float(raw_spd) > 0.0) else 13.89  # type: ignore[arg-type]
        candidates.append((length_m * max(1.0, spd), mx, my))

    candidates.sort(key=lambda item: item[0], reverse=True)
    chosen_xy: list[tuple[float, float]] = []
    probes: list[dict[str, float]] = []

    for _, mx, my in candidates:
        if any(math.hypot(mx - cx, my - cy) < min_spacing_m for cx, cy in chosen_xy):
            continue
        chosen_xy.append((mx, my))
        lon, lat = meters_to_lonlat(mx, my, origin_lon, origin_lat)
        probes.append({"lat": round(lat, 6), "lon": round(lon, 6)})
        if len(probes) >= bounded_max:
            break

    return probes


def _polyline_fingerprint(coords: list[dict[str, float]]) -> str:
    first = coords[0]
    mid = coords[len(coords) // 2]
    last = coords[-1]
    return (
        f"{len(coords)}:"
        f"{first['latitude']:.5f},{first['longitude']:.5f}:"
        f"{mid['latitude']:.5f},{mid['longitude']:.5f}:"
        f"{last['latitude']:.5f},{last['longitude']:.5f}"
    )


def fetch_tomtom_corridor_flow(
    probes: list[dict[str, float]],
    api_key: str,
    *,
    timeout_sec: float = 8.0,
    total_deadline_sec: float = DEFAULT_TOTAL_DEADLINE_SEC,
) -> dict[str, object]:
    """Fetch Flow Segment Data polylines from TomTom API with byte caps, deadline, fail-fast & key redaction."""
    key = api_key.strip()
    if not key:
        raise ValueError("TomTom API key is required for live snapshot fetch.")

    capped_probes = probes[:MAX_PROBES]
    req_cap = max(0.5, min(60.0, float(timeout_sec))) if _is_finite_num(timeout_sec) else 8.0
    dead_sec = max(0.5, float(total_deadline_sec)) if _is_finite_num(total_deadline_sec) else DEFAULT_TOTAL_DEADLINE_SEC
    deadline = time.monotonic() + dead_sec
    segments: list[dict[str, object]] = []
    seen_polylines: set[str] = set()
    aborted_reason: Optional[str] = None
    failed_count = 0

    for idx, probe in enumerate(capped_probes):
        remaining = deadline - time.monotonic()
        if remaining <= 0.0:
            aborted_reason = "Total deadline exceeded"
            print(f"[warn] TomTom fetch stopped at probe {idx}/{len(capped_probes)}: {aborted_reason}", file=sys.stderr)
            break
        raw_lat = probe.get("lat") if isinstance(probe, dict) else None
        raw_lon = probe.get("lon") if isinstance(probe, dict) else None
        if not (_is_finite_num(raw_lat) and _is_finite_num(raw_lon)):
            failed_count += 1
            continue
        lat, lon = float(raw_lat), float(raw_lon)  # type: ignore[arg-type]
        if abs(lat) > 90.0 or abs(lon) > 180.0:
            failed_count += 1
            continue

        url = (
            "https://api.tomtom.com/traffic/services/4/flowSegmentData/relative0/10/json"
            f"?point={lat:.5f},{lon:.5f}&unit=KMPH&key={urllib.parse.quote(key, safe='')}"
        )
        req = urllib.request.Request(url, headers={"User-Agent": "SUMO-Lens/1.0"})
        req_timeout = max(0.05, min(req_cap, remaining))
        try:
            with urllib.request.urlopen(req, timeout=req_timeout) as resp:
                status = getattr(resp, "status", 200)
                if status != 200:
                    failed_count += 1
                    print(f"[warn] TomTom probe {idx + 1}/{len(capped_probes)} returned HTTP {status}", file=sys.stderr)
                    if status in (401, 403, 429):
                        aborted_reason = f"HTTP {status}"
                        break
                    continue
                body = resp.read(MAX_RESPONSE_BYTES + 1)
                if len(body) > MAX_RESPONSE_BYTES:
                    failed_count += 1
                    print(f"[warn] TomTom probe {idx + 1}/{len(capped_probes)} exceeded {MAX_RESPONSE_BYTES} B limit.", file=sys.stderr)
                    continue
                payload = json.loads(body.decode("utf-8"))
                if not isinstance(payload, dict):
                    failed_count += 1
                    continue
                seg = payload.get("flowSegmentData")
                if not isinstance(seg, dict):
                    failed_count += 1
                    continue
                cur = seg.get("currentSpeed")
                ff = seg.get("freeFlowSpeed")
                if not (_is_finite_num(cur) and _is_finite_num(ff)):
                    failed_count += 1
                    continue
                cur_f, ff_f = float(cur), float(ff)  # type: ignore[arg-type]
                if cur_f < 0.0 or ff_f <= 0.0:
                    failed_count += 1
                    continue
                norm_conf = _normalize_confidence(seg.get("confidence"))
                if norm_conf is None:
                    failed_count += 1
                    continue
                coord_wrap = seg.get("coordinates")
                raw_coords = coord_wrap.get("coordinate", []) if isinstance(coord_wrap, dict) else []
                coords_clean: list[dict[str, float]] = []
                if isinstance(raw_coords, list):
                    for c in raw_coords:
                        if isinstance(c, dict) and _is_finite_num(c.get("latitude")) and _is_finite_num(c.get("longitude")):
                            clat, clon = float(c["latitude"]), float(c["longitude"])  # type: ignore[arg-type]
                            if abs(clat) <= 90.0 and abs(clon) <= 180.0:
                                coords_clean.append({"latitude": clat, "longitude": clon})
        except urllib.error.HTTPError as exc:
            failed_count += 1
            safe_msg = _redact_secret(str(exc))
            print(f"[warn] TomTom probe {idx + 1}/{len(capped_probes)} HTTP error: {safe_msg}", file=sys.stderr)
            if exc.code in (401, 403, 429):
                aborted_reason = f"HTTP {exc.code}"
                break
            continue
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, UnicodeDecodeError, ValueError, OSError) as exc:
            failed_count += 1
            print(f"[warn] TomTom probe {idx + 1}/{len(capped_probes)} skipped: {_redact_secret(str(exc))}", file=sys.stderr)
            continue

        if len(coords_clean) >= 2:
            fp = _polyline_fingerprint(coords_clean)
            if fp in seen_polylines:
                continue
            seen_polylines.add(fp)
        segments.append({
            "lat": lat,
            "lon": lon,
            "currentSpeedKmh": cur_f,
            "freeFlowSpeedKmh": ff_f,
            "confidence": norm_conf,
            "roadClosure": seg.get("roadClosure") is True,
            "coordinates": coords_clean,
        })

    out: dict[str, object] = {
        "schemaVersion": 1,
        "source": "tomtom-flow",
        "capturedAt": _dt.datetime.now(_dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "probesRequested": len(capped_probes),
        "probesMatched": len(segments),
        "failedCount": failed_count,
        "segments": segments,
    }
    if aborted_reason is not None:
        out["abortedReason"] = aborted_reason
    return out


def load_tomtom_snapshot(path: Path) -> dict[str, object]:
    if not path.is_file():
        raise FileNotFoundError(f"TomTom snapshot not found: {path}")
    if path.stat().st_size > MAX_SNAPSHOT_BYTES:
        raise ValueError(f"TomTom snapshot exceeds {MAX_SNAPSHOT_BYTES} byte safety cap: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        raise ValueError(f"Invalid TomTom snapshot JSON: {path}")
    for i, seg in enumerate(data["segments"]):
        if not isinstance(seg, dict):
            raise ValueError(f"Invalid segment at index {i} inside TomTom snapshot: {path}")
        if seg.get("roadClosure") is not None and not isinstance(seg.get("roadClosure"), bool):
            raise ValueError(f"Invalid roadClosure (must be bool) at segment {i}: {path}")
        if seg.get("coordinates") is not None and not isinstance(seg.get("coordinates"), list):
            raise ValueError(f"Invalid coordinates (must be list) at segment {i}: {path}")
    return data


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch a TomTom Flow Segment snapshot for SUMO Lens calibration.")
    parser.add_argument("--net", type=Path, required=True, help="SUMO .net.xml(.gz) file.")
    parser.add_argument(
        "--api-key",
        default=None,
        help="TomTom API key (prefer TOMTOM_API_FREE env var so key is not exposed in process lists).",
    )
    parser.add_argument("--max-probes", type=int, default=25, help="Maximum stratified probes (default: 25).")
    parser.add_argument("--min-spacing", type=float, default=150.0, help="Minimum probe spacing in meters.")
    parser.add_argument("-o", "--output", type=Path, required=True, help="Output snapshot JSON path.")
    args = parser.parse_args(argv)

    if args.api_key:
        print("[warn] Passing --api-key on CLI exposes it in process lists; prefer TOMTOM_API_FREE env var.", file=sys.stderr)
    api_key = (args.api_key or os.environ.get("TOMTOM_API_FREE") or "").strip()
    if not api_key:
        print("[error] Set TOMTOM_API_FREE env var or pass --api-key.", file=sys.stderr)
        return 2

    script_dir = str(Path(__file__).resolve().parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    from sumo_to_sumoviz import parse_net_xml

    net_data = parse_net_xml(args.net)
    if net_data.coord_mode != "wgs84":
        print("[error] Network must use WGS84 coordinates for TomTom calibration.", file=sys.stderr)
        return 2

    probes = select_stratified_probes(
        net_data.lanes,
        net_data.origin_lon,
        net_data.origin_lat,
        max_probes=max(1, min(MAX_PROBES, args.max_probes)),
        min_spacing_m=max(50.0, args.min_spacing),
    )
    snapshot = fetch_tomtom_corridor_flow(probes, api_key)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
    print(f"[tomtom-cal] Wrote {args.output} ({snapshot['probesMatched']}/{snapshot['probesRequested']} segments)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
