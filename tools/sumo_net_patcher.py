#!/usr/bin/env python3
"""Zero-dependency geometry and traffic-light phase normalization helpers for SUMO .net.xml."""

from __future__ import annotations

import math

_VALID_TL_STATE_CHARS = frozenset("GgyrRsoOu")


def clean_polyline(
    pts: list[tuple[float, float]],
    min_seg_m: float = 0.25,
) -> list[tuple[float, float]]:
    """Remove non-finite points, duplicate consecutive vertices, and micro-kinks."""
    finite: list[tuple[float, float]] = [
        (float(x), float(y))
        for x, y in pts
        if math.isfinite(x) and math.isfinite(y)
    ]
    if len(finite) < 2:
        return []

    threshold = max(1e-6, float(min_seg_m))
    cleaned: list[tuple[float, float]] = [finite[0]]

    for pt in finite[1:-1]:
        if math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) < threshold:
            continue
        if (
            len(cleaned) >= 2
            and math.hypot(pt[0] - cleaned[-2][0], pt[1] - cleaned[-2][1]) < threshold
            and math.hypot(cleaned[-1][0] - cleaned[-2][0], cleaned[-1][1] - cleaned[-2][1])
            < threshold * 4.0
        ):
            cleaned.pop()
            if math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) < threshold:
                continue
        cleaned.append(pt)

    last = finite[-1]
    if math.hypot(last[0] - cleaned[-1][0], last[1] - cleaned[-1][1]) >= threshold:
        cleaned.append(last)
    elif (
        len(cleaned) >= 2
        and math.hypot(last[0] - cleaned[-2][0], last[1] - cleaned[-2][1]) >= threshold
    ):
        cleaned[-1] = last

    return cleaned if len(cleaned) >= 2 else []


def clean_polygon(
    pts: list[tuple[float, float]],
    min_area_m2: float = 1.0,
) -> list[tuple[float, float]]:
    """Remove duplicate polygon vertices and drop degenerate tiny slivers."""
    finite: list[tuple[float, float]] = [
        (float(x), float(y))
        for x, y in pts
        if math.isfinite(x) and math.isfinite(y)
    ]
    if len(finite) < 3:
        return []

    dup_eps = 1e-4
    cleaned: list[tuple[float, float]] = []
    for pt in finite:
        if not cleaned or math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) > dup_eps:
            cleaned.append(pt)

    if (
        len(cleaned) >= 2
        and math.hypot(cleaned[-1][0] - cleaned[0][0], cleaned[-1][1] - cleaned[0][1]) <= dup_eps
    ):
        cleaned.pop()

    if len(cleaned) < 3:
        return []

    twice_area = 0.0
    count = len(cleaned)
    for i in range(count):
        x0, y0 = cleaned[i]
        x1, y1 = cleaned[(i + 1) % count]
        twice_area += x0 * y1 - x1 * y0
    area = 0.5 * abs(twice_area)

    if area < max(1e-9, float(min_area_m2)):
        return []

    return cleaned


def normalize_tl_phases(phases: list[tuple[float, str]]) -> list[dict[str, object]]:
    """Validate positive phase durations and non-empty SUMO signal state strings."""
    normalized: list[dict[str, object]] = []
    for duration, state in phases:
        try:
            dur_val = float(duration)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(dur_val) or dur_val <= 0.0:
            continue
        if not isinstance(state, str):
            continue
        state_str = state.strip()
        if not state_str or not all(ch in _VALID_TL_STATE_CHARS for ch in state_str):
            continue
        normalized.append({"duration": dur_val, "state": state_str})
    return normalized
