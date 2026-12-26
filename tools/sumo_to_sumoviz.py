#!/usr/bin/env python3
"""Zero-dependency streaming converter: SUMO .fcd.xml(.gz) + optional .net.xml(.gz) -> .sumoviz v1.

Produces a byte-exact Little-Endian Structure-of-Arrays (SoA) binary bundle matching
`src/core/sumoviz.ts` in SUMO Lens:
  - 16-byte header: <4sHHII (magic=b"SVIZ", schemaVersion=1, flags, manifestByteLen, frameCount)
  - UTF-8 JSON manifest + zero-pad to 4-byte boundary
  - frameTimes: float32[frameCount] (4B aligned)
  - frameOffsets: uint32[frameCount + 1] (4B aligned; [0]=0, monotonic, [frameCount]=totalRecords)
  - vehId: uint32[totalRecords] (4B aligned)
  - dxMeters: float32[totalRecords] (4B aligned; East meters from originLon, R_EARTH=6378137)
  - dyMeters: float32[totalRecords] (4B aligned; North meters from originLat, R_EARTH=6378137)
  - headingU16: uint16[totalRecords] (2B aligned; round(normDeg / 360 * 65535))
  - speedU16: uint16[totalRecords] (2B aligned; round(clamp(mps, 0, 655.35) * 100))
  - vType: uint8[totalRecords] (0: car, 1: bus, 2: truck, 3: bike) + zero-pad to 4B boundary
"""

from __future__ import annotations

import argparse
from array import array
from dataclasses import dataclass, field
import gzip
import io
import json
import math
import os
from pathlib import Path
import re
import struct
import sys
from typing import Callable, Optional
import xml.etree.ElementTree as ET

try:
    from sumo_net_patcher import clean_polygon, clean_polyline, normalize_tl_phases
except ImportError:
    _tools_dir = str(Path(__file__).resolve().parent)
    if _tools_dir not in sys.path:
        sys.path.insert(0, _tools_dir)
    from sumo_net_patcher import clean_polygon, clean_polyline, normalize_tl_phases

SUMOVIZ_MAGIC = b"SVIZ"
SUMOVIZ_SCHEMA_VERSION = 1
HEADER_BYTES = 16
R_EARTH = 6378137.0
WGS84_F = 1.0 / 298.257223563
WGS84_E2 = WGS84_F * (2.0 - WGS84_F)
DEG_TO_RAD = math.pi / 180.0
DEFAULT_MAX_RECORDS = 8_000_000
MAX_LANES = 25_000
MAX_MANIFEST_BYTES = 64 * 1024 * 1024
VTYPE_NAMES = ["car", "bus", "truck", "bike", "pedestrian", "rail"]

_FORBIDDEN_XML_RE = re.compile(rb"<!\s*(?:doctype|entity)\b", re.IGNORECASE)
_RAIL_RE = re.compile(r"(?:^|[^a-z])(?:rail|train|tram|subway|metro|lightrail|s-bahn|u-bahn)")
_PED_RE = re.compile(r"(?:^|[^a-z])(?:ped|pedestrian|person|walker|foot)")
_BUS_RE = re.compile(r"(?:^|[^a-z])(?:bus|coach|transit|shuttle)")
_TRUCK_RE = re.compile(r"(?:^|[^a-z])(?:truck|trailer|hgv|delivery|lorry|freight|cargo|semi)")
_BIKE_RE = re.compile(r"(?:^|[^a-z])(?:bike|bicycle|cycle|moped|motor|scooter|ebike)")
_RAIL_PREFIXES = ("rail", "train", "tram", "metro", "subway")
_PED_PREFIXES = ("ped", "person", "walker")
_BUS_PREFIXES = ("bus", "coach")
_TRUCK_PREFIXES = ("truck", "trailer", "delivery")
_BIKE_PREFIXES = ("bike", "bicycle", "moped", "motor")


class _SafeXmlStream(io.RawIOBase):
    """Streaming wrapper that rejects <!DOCTYPE and <!ENTITY declarations (XXE/Billion-Laughs guard)."""

    def __init__(self, inner: io.BufferedIOBase) -> None:
        super().__init__()
        self._inner = inner
        self._tail = b""
        self._checked_bom = False
        self._max_bytes: Optional[int] = None
        self._bytes_read = 0

    def readable(self) -> bool:
        return True

    def read(self, size: int = -1) -> bytes:
        chunk = self._inner.read(size if size is not None and size > 0 else 65536)
        if not chunk:
            return b""
        if not self._checked_bom:
            self._checked_bom = True
            # Detect UTF-16/UTF-32 encoded DOCTYPE/ENTITY declarations as well.
            if chunk.startswith((b"\xff\xfe", b"\xfe\xff")) or b"\x00" in chunk[:64]:
                collapsed = chunk.replace(b"\x00", b"")
                if _FORBIDDEN_XML_RE.search(collapsed):
                    raise ValueError("Rejected XML containing <!DOCTYPE> or <!ENTITY> declaration.")
        window = self._tail + chunk
        if _FORBIDDEN_XML_RE.search(window):
            raise ValueError("Rejected XML containing <!DOCTYPE> or <!ENTITY> declaration.")
        # Keep 32-byte overlap so tokens split across read boundaries cannot slip through.
        self._tail = window[-32:]
        if self._max_bytes is not None:
            self._bytes_read += len(chunk)
            if self._bytes_read > self._max_bytes:
                raise ValueError(
                    f"Decompressed XML exceeded safe limit ({self._max_bytes // (1024 * 1024)} MB / 20x ratio)."
                )
        return chunk


def _is_gzip_file(path: Path) -> bool:
    if path.suffix.lower() == ".gz":
        return True
    with path.open("rb") as fh:
        return fh.read(2) == b"\x1f\x8b"


MAX_GZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
MAX_GZIP_RATIO = 20
MAX_FRAMES = 500_000


def _open_xml_safe(path: Path) -> tuple[io.BufferedIOBase, _SafeXmlStream]:
    is_gz = _is_gzip_file(path)
    raw_fh: io.BufferedIOBase = gzip.open(path, "rb") if is_gz else path.open("rb")
    max_bytes: Optional[int] = None
    if is_gz:
        compressed_size = path.stat().st_size
        max_bytes = min(MAX_GZIP_UNCOMPRESSED_BYTES, max(compressed_size * MAX_GZIP_RATIO, 64 * 1024))
    # Inspect header eagerly so malformed XXE files fail before iterparse spins up.
    peek = raw_fh.peek(65536) if hasattr(raw_fh, "peek") else b""
    if peek:
        sample = peek.replace(b"\x00", b"") if b"\x00" in peek[:64] else peek
        if _FORBIDDEN_XML_RE.search(sample):
            raw_fh.close()
            raise ValueError(f"Rejected XML containing <!DOCTYPE> or <!ENTITY> declaration: {path}")
    stream = _SafeXmlStream(raw_fh)
    stream._max_bytes = max_bytes
    stream._bytes_read = 0
    return raw_fh, stream


def _pad4_len(n: int) -> int:
    return (4 - (n % 4)) % 4


def _js_round(value: float) -> int:
    """Match JavaScript Math.round() half-toward-+Infinity for non-negative values."""
    return math.floor(value + 0.5)


def encode_heading_u16(deg: float) -> int:
    if not math.isfinite(deg):
        deg = 0.0
    norm = ((deg % 360.0) + 360.0) % 360.0
    return _js_round((norm / 360.0) * 65535.0) & 0xFFFF


def encode_speed_u16(mps: float) -> int:
    clamped = max(0.0, min(655.35, mps if math.isfinite(mps) else 0.0))
    return _js_round(clamped * 100.0) & 0xFFFF


def lonlat_to_meters(lon: float, lat: float, origin_lon: float, origin_lat: float) -> tuple[float, float]:
    sin_lat = math.sin(origin_lat * DEG_TO_RAD)
    w = 1.0 - WGS84_E2 * sin_lat * sin_lat
    sqrt_w = math.sqrt(w)
    rn = R_EARTH / sqrt_w
    rm = (R_EARTH * (1.0 - WGS84_E2)) / (w * sqrt_w)
    cos_lat = max(1e-6, math.cos(origin_lat * DEG_TO_RAD))
    dx = (lon - origin_lon) * DEG_TO_RAD * rn * cos_lat
    dy = (lat - origin_lat) * DEG_TO_RAD * rm
    return dx, dy


def classify_vtype(type_attr: Optional[str], veh_id_str: str) -> int:
    """Classify SUMO agent type: 0=car, 1=bus, 2=truck, 3=bike, 4=pedestrian, 5=rail.

    Uses the SUMO `type` attribute first; falls back to vehicle/person ID prefix only if `type` is missing.
    """
    if type_attr is not None and type_attr.strip():
        s = type_attr.strip().lower()
        if _RAIL_RE.search(s):
            return 5
        if _PED_RE.search(s):
            return 4
        if _BUS_RE.search(s):
            return 1
        if _TRUCK_RE.search(s):
            return 2
        if _BIKE_RE.search(s):
            return 3
        return 0

    low_id = veh_id_str.strip().lower()
    if low_id.startswith(_RAIL_PREFIXES):
        return 5
    if low_id.startswith(_PED_PREFIXES):
        return 4
    if low_id.startswith(_BUS_PREFIXES):
        return 1
    if low_id.startswith(_TRUCK_PREFIXES):
        return 2
    if low_id.startswith(_BIKE_PREFIXES):
        return 3
    return 0


def _make_array(typecode: str, expected_itemsize: int) -> array:
    arr = array(typecode)
    if arr.itemsize != expected_itemsize:
        raise RuntimeError(
            f"Platform array({typecode!r}) itemsize is {arr.itemsize}, expected {expected_itemsize}."
        )
    return arr


def _array_to_le_bytes(arr: array) -> bytes:
    if sys.byteorder != "little" and arr.itemsize > 1:
        swapped = array(arr.typecode, arr)
        swapped.byteswap()
        return swapped.tobytes()
    return arr.tobytes()


def _parse_float_pair(text: str) -> Optional[tuple[float, float]]:
    parts = text.split(",")
    if len(parts) < 2:
        return None
    try:
        x = float(parts[0])
        y = float(parts[1])
    except ValueError:
        return None
    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    return x, y


@dataclass
class NetData:
    coord_mode: str  # "wgs84" or "local_xy"
    origin_lon: float
    origin_lat: float
    center_x: float
    center_y: float
    net_offset_x: float
    net_offset_y: float
    proj_parameter: str
    xy_to_lonlat: Optional[Callable[[float, float], Optional[tuple[float, float]]]]
    lanes: list[dict[str, object]]
    junctions: list[dict[str, object]]
    crosswalks: list[dict[str, object]]
    signals: list[dict[str, float]]
    stop_lines: list[dict[str, object]]
    tl_logics: dict[str, list[dict[str, object]]] = field(default_factory=dict)


def _build_utm_wgs84_projector(
    proj_parameter: str,
    net_offset_x: float,
    net_offset_y: float,
) -> Optional[Callable[[float, float], Optional[tuple[float, float]]]]:
    """Pure-stdlib Snyder (1987) WGS84 UTM inverse so SUMO OSM nets work with zero dependencies."""
    if "+proj=utm" not in proj_parameter:
        return None
    m_zone = re.search(r"\+zone=(\d{1,2})\b", proj_parameter)
    if not m_zone:
        return None
    zone = int(m_zone.group(1))
    if not (1 <= zone <= 60):
        return None
    is_south = bool(re.search(r"\+south\b", proj_parameter))

    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = 2.0 * f - f * f
    e_prime2 = e2 / (1.0 - e2)
    k0 = 0.9996
    lon0_rad = math.radians((zone - 1) * 6.0 - 180.0 + 3.0)
    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))

    c1 = 3.0 * e1 / 2.0 - 27.0 * (e1 ** 3) / 32.0
    c2 = 21.0 * (e1 ** 2) / 16.0 - 55.0 * (e1 ** 4) / 32.0
    c3 = 151.0 * (e1 ** 3) / 96.0
    c4 = 1097.0 * (e1 ** 4) / 512.0
    m_denom = a * (1.0 - e2 / 4.0 - 3.0 * (e2 ** 2) / 64.0 - 5.0 * (e2 ** 3) / 256.0)

    def _proj_utm(x: float, y: float) -> Optional[tuple[float, float]]:
        easting = x - net_offset_x - 500000.0
        northing = y - net_offset_y - (10000000.0 if is_south else 0.0)
        m = northing / k0
        mu = m / m_denom
        phi1 = (
            mu
            + c1 * math.sin(2.0 * mu)
            + c2 * math.sin(4.0 * mu)
            + c3 * math.sin(6.0 * mu)
            + c4 * math.sin(8.0 * mu)
        )
        sin_p = math.sin(phi1)
        cos_p = math.cos(phi1)
        tan_p = math.tan(phi1)
        n1 = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
        t1 = tan_p * tan_p
        c_val = e_prime2 * cos_p * cos_p
        r1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p * sin_p) ** 1.5)
        d = easting / (n1 * k0)

        lat = phi1 - (n1 * tan_p / r1) * (
            (d ** 2) / 2.0
            - (5.0 + 3.0 * t1 + 10.0 * c_val - 4.0 * (c_val ** 2) - 9.0 * e_prime2) * (d ** 4) / 24.0
            + (61.0 + 90.0 * t1 + 298.0 * c_val + 45.0 * (t1 ** 2) - 252.0 * e_prime2 - 3.0 * (c_val ** 2)) * (d ** 6) / 720.0
        )
        lon = lon0_rad + (
            d
            - (1.0 + 2.0 * t1 + c_val) * (d ** 3) / 6.0
            + (5.0 - 2.0 * c_val + 28.0 * t1 - 3.0 * (c_val ** 2) + 8.0 * e_prime2 + 24.0 * (t1 ** 2)) * (d ** 5) / 120.0
        ) / cos_p

        lon_deg = math.degrees(lon)
        lat_deg = math.degrees(lat)
        if math.isfinite(lon_deg) and math.isfinite(lat_deg) and abs(lon_deg) <= 180.0 and abs(lat_deg) <= 90.0:
            return lon_deg, lat_deg
        return None

    return _proj_utm


def _build_xy_to_lonlat(
    net_path: Path,
    proj_parameter: str,
    net_offset_x: float,
    net_offset_y: float,
) -> Optional[Callable[[float, float], Optional[tuple[float, float]]]]:
    if not proj_parameter or proj_parameter == "!":
        return None

    if proj_parameter.upper() == "WGS84":
        return lambda x, y: (x - net_offset_x, y - net_offset_y)

    # Prefer pyproj to avoid double-parsing large .net.xml files; fall back to pure-stdlib UTM, then sumolib.
    try:
        from pyproj import Transformer  # type: ignore[import-not-found]

        transformer = Transformer.from_crs(proj_parameter, "EPSG:4326", always_xy=True)

        def _proj_pyproj(x: float, y: float) -> Optional[tuple[float, float]]:
            lon, lat = transformer.transform(x - net_offset_x, y - net_offset_y)
            if math.isfinite(lon) and math.isfinite(lat) and abs(lon) <= 180.0 and abs(lat) <= 90.0:
                return float(lon), float(lat)
            return None

        return _proj_pyproj
    except ImportError:
        pass
    except (ValueError, RuntimeError) as exc:
        print(f"[warn] pyproj CRS init failed ({exc}); falling back to stdlib UTM / sumolib.", file=sys.stderr)

    utm_proj = _build_utm_wgs84_projector(proj_parameter, net_offset_x, net_offset_y)
    if utm_proj is not None:
        return utm_proj

    try:
        sumo_home = os.environ.get("SUMO_HOME")
        for candidate in (
            Path(sumo_home) / "tools" if sumo_home else None,
            Path("/usr/share/sumo/tools"),
            Path("/usr/local/share/sumo/tools"),
        ):
            if candidate is not None and candidate.is_dir():
                c_str = str(candidate)
                if c_str not in sys.path:
                    sys.path.append(c_str)

        import sumolib  # type: ignore[import-not-found]

        net_obj = sumolib.net.readNet(str(net_path))

        def _proj_sumolib(x: float, y: float) -> Optional[tuple[float, float]]:
            lon, lat = net_obj.convertXY2LonLat(x, y)
            if math.isfinite(lon) and math.isfinite(lat) and abs(lon) <= 180.0 and abs(lat) <= 90.0:
                return float(lon), float(lat)
            return None

        return _proj_sumolib
    except ImportError:
        print(
            "[warn] Neither pyproj nor sumolib is installed; falling back to local_xy mode for projected network.",
            file=sys.stderr,
        )
        return None
    except (ValueError, RuntimeError, OSError) as exc:
        print(f"[warn] sumolib CRS init failed ({exc}); falling back to local_xy mode.", file=sys.stderr)
        return None


def is_motorized_lane(allow_attr: str, disallow_attr: str) -> bool:
    """Return True if a SUMO lane permits motorized road traffic (passenger, bus, or truck)."""
    motorized_classes = {"passenger", "bus", "truck", "private", "delivery", "taxi", "all"}
    allow_toks = set(allow_attr.split())
    disallow_toks = set(disallow_attr.split())
    if allow_toks:
        return bool(allow_toks & motorized_classes)
    if "all" in disallow_toks:
        return False
    if "passenger" in disallow_toks and not ({"bus", "truck"} - disallow_toks):
        return False
    return True


def parse_net_xml(net_path: Path) -> NetData:
    net_offset_x = 0.0
    net_offset_y = 0.0
    conv_bounds: Optional[tuple[float, float, float, float]] = None
    proj_parameter = "!"
    raw_lanes: list[tuple[str, list[tuple[float, float]], Optional[float], Optional[float], bool]] = []
    raw_crosswalks: list[tuple[list[tuple[float, float]], Optional[float]]] = []
    raw_signals: list[tuple[float, float]] = []
    raw_junctions: list[list[tuple[float, float]]] = []
    tl_logics: dict[str, list[dict[str, object]]] = {}
    lane_to_tl: dict[str, tuple[str, int]] = {}

    raw_fh, safe_stream = _open_xml_safe(net_path)
    try:
        in_internal_edge = False
        in_crossing_edge = False
        current_tl_id: Optional[str] = None
        current_tl_phases: list[tuple[float, str]] = []
        root: Optional[ET.Element] = None
        for event, elem in ET.iterparse(safe_stream, events=("start", "end")):
            if root is None and event == "start":
                root = elem

            tag = elem.tag.rsplit("}", 1)[-1]
            if event == "start":
                if tag == "location":
                    offset_pair = _parse_float_pair(elem.attrib.get("netOffset", ""))
                    if offset_pair is not None:
                        net_offset_x, net_offset_y = offset_pair
                    conv_str = elem.attrib.get("convBoundary", "")
                    if conv_str:
                        parts = conv_str.split(",")
                        if len(parts) >= 4:
                            try:
                                vals = tuple(float(p) for p in parts[:4])
                                if all(math.isfinite(v) for v in vals):
                                    conv_bounds = vals  # type: ignore[assignment]
                            except ValueError:
                                pass
                    proj_attr = elem.attrib.get("projParameter")
                    if proj_attr is not None:
                        proj_parameter = proj_attr.strip()
                elif tag == "edge":
                    fn = elem.attrib.get("function", "")
                    in_internal_edge = fn == "internal"
                    in_crossing_edge = fn == "crossing"
                elif tag == "tlLogic":
                    tl_id_attr = elem.attrib.get("id", "").strip()
                    current_tl_id = tl_id_attr if tl_id_attr else None
                    current_tl_phases = []
                elif tag == "junction":
                    jtype = elem.attrib.get("type", "")
                    if jtype == "traffic_light":
                        jx_s = elem.attrib.get("x")
                        jy_s = elem.attrib.get("y")
                        if jx_s is not None and jy_s is not None:
                            try:
                                jx, jy = float(jx_s), float(jy_s)
                                if math.isfinite(jx) and math.isfinite(jy):
                                    raw_signals.append((jx, jy))
                            except ValueError:
                                pass
                    if jtype != "internal" and len(raw_junctions) < 1500:
                        jshape = elem.attrib.get("shape", "")
                        if jshape:
                            jcoords: list[tuple[float, float]] = []
                            for tok in jshape.strip().split():
                                pt = _parse_float_pair(tok)
                                if pt is not None:
                                    jcoords.append(pt)
                            if len(jcoords) >= 3:
                                raw_junctions.append(jcoords)
            else:
                if tag == "lane" and in_crossing_edge and len(raw_crosswalks) < 2000:
                    shape_str = elem.attrib.get("shape", "")
                    if shape_str:
                        coords: list[tuple[float, float]] = []
                        for tok in shape_str.strip().split():
                            pt = _parse_float_pair(tok)
                            if pt is not None:
                                coords.append(pt)
                        if len(coords) >= 2:
                            w_val: Optional[float] = None
                            w_str = elem.attrib.get("width")
                            if w_str is not None:
                                try:
                                    wf = float(w_str)
                                    if math.isfinite(wf) and wf > 0:
                                        w_val = round(wf, 2)
                                except ValueError:
                                    pass
                            raw_crosswalks.append((coords, w_val))
                    elem.clear()
                elif tag == "lane" and not in_internal_edge and not in_crossing_edge and len(raw_lanes) < MAX_LANES:
                    lane_id = elem.attrib.get("id", "")
                    shape_str = elem.attrib.get("shape", "")
                    if lane_id and not lane_id.startswith(":") and shape_str:
                        coords = []
                        for tok in shape_str.strip().split():
                            pt = _parse_float_pair(tok)
                            if pt is not None:
                                coords.append(pt)
                        if len(coords) >= 2:
                            width: Optional[float] = None
                            speed_limit: Optional[float] = None
                            w_str = elem.attrib.get("width")
                            s_str = elem.attrib.get("speed")
                            if w_str is not None:
                                try:
                                    w_val_f = float(w_str)
                                    if math.isfinite(w_val_f) and w_val_f > 0:
                                        width = round(w_val_f, 3)
                                except ValueError:
                                    pass
                            if s_str is not None:
                                try:
                                    s_val = float(s_str)
                                    if math.isfinite(s_val) and s_val > 0:
                                        speed_limit = round(s_val, 3)
                                except ValueError:
                                    pass
                            motorized = is_motorized_lane(
                                elem.attrib.get("allow", ""),
                                elem.attrib.get("disallow", ""),
                            )
                            raw_lanes.append((lane_id, coords, width, speed_limit, motorized))
                    elem.clear()
                elif tag == "edge":
                    in_internal_edge = False
                    in_crossing_edge = False
                    elem.clear()
                    if root is not None:
                        root.clear()
                elif tag == "phase":
                    if current_tl_id is not None:
                        dur_s = elem.attrib.get("duration")
                        state_s = elem.attrib.get("state", "")
                        if dur_s is not None:
                            try:
                                dur_val = float(dur_s)
                                current_tl_phases.append((dur_val, state_s))
                            except ValueError:
                                pass
                    elem.clear()
                elif tag == "tlLogic":
                    if current_tl_id is not None and current_tl_phases:
                        normalized_phases = normalize_tl_phases(current_tl_phases)
                        if normalized_phases:
                            tl_logics[current_tl_id] = normalized_phases
                    current_tl_id = None
                    current_tl_phases = []
                    elem.clear()
                    if root is not None:
                        root.clear()
                elif tag == "connection":
                    from_edge = elem.attrib.get("from", "").strip()
                    from_lane = elem.attrib.get("fromLane", "").strip()
                    tl_id = elem.attrib.get("tl", "").strip()
                    link_idx_s = elem.attrib.get("linkIndex", "").strip()
                    if from_edge and not from_edge.startswith(":") and from_lane and tl_id and link_idx_s:
                        try:
                            link_idx = int(link_idx_s)
                        except ValueError:
                            link_idx = -1
                        if link_idx >= 0:
                            lane_to_tl.setdefault(f"{from_edge}_{from_lane}", (tl_id, link_idx))
                    elem.clear()
                    if root is not None:
                        root.clear()
    finally:
        raw_fh.close()

    if conv_bounds is not None:
        center_x = (conv_bounds[0] + conv_bounds[2]) * 0.5
        center_y = (conv_bounds[1] + conv_bounds[3]) * 0.5
    elif raw_lanes:
        xs = [pt[0] for _, pts, _, _, _ in raw_lanes for pt in pts]
        ys = [pt[1] for _, pts, _, _, _ in raw_lanes for pt in pts]
        center_x = (min(xs) + max(xs)) * 0.5
        center_y = (min(ys) + max(ys)) * 0.5
    else:
        center_x = 0.0
        center_y = 0.0

    xy_to_lonlat = _build_xy_to_lonlat(net_path, proj_parameter, net_offset_x, net_offset_y)
    coord_mode = "local_xy"
    origin_lon = 0.0
    origin_lat = 0.0

    if xy_to_lonlat is not None:
        try:
            origin_ll = xy_to_lonlat(center_x, center_y)
        except Exception as exc:
            print(f"[warn] Projection failed ({exc}); falling back to local_xy.", file=sys.stderr)
            origin_ll = None
            xy_to_lonlat = None
        if origin_ll is not None:
            coord_mode = "wgs84"
            origin_lon, origin_lat = origin_ll
        else:
            xy_to_lonlat = None

    def _proj_pt(x: float, y: float) -> Optional[tuple[float, float]]:
        if coord_mode == "wgs84" and xy_to_lonlat is not None:
            ll = xy_to_lonlat(x, y)
            if ll is None:
                return None
            return lonlat_to_meters(ll[0], ll[1], origin_lon, origin_lat)
        return x - center_x, y - center_y

    lanes_out: list[dict[str, object]] = []
    for lane_id, coords, width, speed_limit, motorized in raw_lanes:
        proj_pts: list[tuple[float, float]] = []
        for x, y in coords:
            res = _proj_pt(x, y)
            if res is not None and math.isfinite(res[0]) and math.isfinite(res[1]):
                proj_pts.append(res)
        cleaned_pts = clean_polyline(proj_pts)
        if len(cleaned_pts) < 2:
            continue
        pts_flat: list[float] = []
        for px, py in cleaned_pts:
            pts_flat.append(round(px, 3))
            pts_flat.append(round(py, 3))
        lane_obj: dict[str, object] = {"id": lane_id, "pts": pts_flat}
        if width is not None:
            lane_obj["width"] = width
        if speed_limit is not None:
            lane_obj["speedLimit"] = speed_limit
        if not motorized:
            lane_obj["motorized"] = False
        lanes_out.append(lane_obj)

    crosswalks_out: list[dict[str, object]] = []
    for coords, cw_w in raw_crosswalks:
        proj_pts = []
        for x, y in coords:
            res = _proj_pt(x, y)
            if res is not None and math.isfinite(res[0]) and math.isfinite(res[1]):
                proj_pts.append(res)
        cleaned_pts = clean_polyline(proj_pts)
        if len(cleaned_pts) >= 2:
            pts_flat = []
            for px, py in cleaned_pts:
                pts_flat.append(round(px, 3))
                pts_flat.append(round(py, 3))
            cw_obj: dict[str, object] = {"pts": pts_flat}
            if cw_w is not None:
                cw_obj["width"] = cw_w
            crosswalks_out.append(cw_obj)

    signals_out: list[dict[str, float]] = []
    for jx, jy in raw_signals[:1000]:
        res = _proj_pt(jx, jy)
        if res is not None and math.isfinite(res[0]) and math.isfinite(res[1]):
            signals_out.append({"dx": round(res[0], 2), "dy": round(res[1], 2)})

    # Derive perpendicular stop-line bars for lanes controlled by a traffic signal
    stop_lines_out: list[dict[str, object]] = []
    if lane_to_tl:
        for lane in lanes_out:
            lane_id = lane.get("id")
            if not isinstance(lane_id, str):
                continue
            tl_info = lane_to_tl.get(lane_id)
            if tl_info is None:
                continue
            pts = lane.get("pts")
            if not isinstance(pts, list) or len(pts) < 4:
                continue
            ex, ey = float(pts[-2]), float(pts[-1])
            px, py = float(pts[-4]), float(pts[-3])
            vx, vy = ex - px, ey - py
            seg_len = math.hypot(vx, vy)
            if seg_len < 1e-6:
                continue
            ux, uy = vx / seg_len, vy / seg_len
            # Pull stop line slightly back (0.8m) from junction edge and span lane width perpendicularly
            w = float(lane.get("width") or 3.2) * 0.48
            cx, cy = ex - ux * 0.8, ey - uy * 0.8
            nx, ny = -uy * w, ux * w
            axis = 0 if abs(uy) >= abs(ux) else 1
            tl_id, link_idx = tl_info
            stop_lines_out.append({
                "pts": [round(cx - nx, 2), round(cy - ny, 2), round(cx + nx, 2), round(cy + ny, 2)],
                "tlId": tl_id,
                "linkIndex": link_idx,
                "axis": axis,
            })
            if len(stop_lines_out) >= 1200:
                break
    elif signals_out:
        for lane in lanes_out:
            pts = lane.get("pts")
            if not isinstance(pts, list) or len(pts) < 4:
                continue
            ex, ey = float(pts[-2]), float(pts[-1])
            px, py = float(pts[-4]), float(pts[-3])
            near_tls = any((ex - s["dx"]) ** 2 + (ey - s["dy"]) ** 2 <= 900.0 for s in signals_out)
            if not near_tls:
                continue
            vx, vy = ex - px, ey - py
            seg_len = math.hypot(vx, vy)
            if seg_len < 0.5:
                continue
            ux, uy = vx / seg_len, vy / seg_len
            # Pull stop line slightly back (0.8m) from junction edge and span lane width perpendicularly
            w = float(lane.get("width") or 3.2) * 0.48
            cx, cy = ex - ux * 0.8, ey - uy * 0.8
            nx, ny = -uy * w, ux * w
            axis = 0 if abs(uy) >= abs(ux) else 1
            stop_lines_out.append({
                "pts": [round(cx - nx, 2), round(cy - ny, 2), round(cx + nx, 2), round(cy + ny, 2)],
                "axis": axis,
            })
            if len(stop_lines_out) >= 1200:
                break

    junctions_out: list[dict[str, object]] = []
    for jcoords in raw_junctions:
        proj_pts = []
        for x, y in jcoords:
            res = _proj_pt(x, y)
            if res is not None and math.isfinite(res[0]) and math.isfinite(res[1]):
                proj_pts.append(res)
        cleaned_poly = clean_polygon(proj_pts)
        if len(cleaned_poly) >= 3:
            pts_flat = []
            for px, py in cleaned_poly:
                pts_flat.append(round(px, 2))
                pts_flat.append(round(py, 2))
            junctions_out.append({"pts": pts_flat})

    return NetData(
        coord_mode=coord_mode,
        origin_lon=origin_lon,
        origin_lat=origin_lat,
        center_x=center_x,
        center_y=center_y,
        net_offset_x=net_offset_x,
        net_offset_y=net_offset_y,
        proj_parameter=proj_parameter,
        xy_to_lonlat=xy_to_lonlat,
        lanes=lanes_out,
        junctions=junctions_out,
        crosswalks=crosswalks_out,
        signals=signals_out,
        stop_lines=stop_lines_out,
        tl_logics=tl_logics,
    )


def _compute_median_dt(frame_times: array) -> float:
    if len(frame_times) < 2:
        return 1.0
    deltas: list[float] = []
    for i in range(len(frame_times) - 1):
        d = float(frame_times[i + 1] - frame_times[i])
        if math.isfinite(d) and d > 1e-6:
            deltas.append(d)
    if not deltas:
        return 1.0
    deltas.sort()
    mid = len(deltas) // 2
    if len(deltas) % 2 == 1:
        return deltas[mid]
    return (deltas[mid - 1] + deltas[mid]) * 0.5


def extract_osm_parks(osm_path: Path, origin_lon: float, origin_lat: float, cap: int = 250) -> list[dict[str, object]]:
    """Extract closed green-area polygons (parks, gardens, grass, woods) from an OSM XML(.gz) file."""
    nodes: dict[str, tuple[float, float]] = {}
    parks: list[dict[str, object]] = []
    park_tags = {
        ("leisure", "park"),
        ("leisure", "garden"),
        ("landuse", "grass"),
        ("landuse", "forest"),
        ("landuse", "meadow"),
        ("landuse", "recreation_ground"),
        ("natural", "wood"),
    }
    raw_fh, safe_stream = _open_xml_safe(osm_path)
    try:
        way_refs: list[str] = []
        is_park = False
        for event, elem in ET.iterparse(safe_stream, events=("start", "end")):
            tag = elem.tag.rsplit("}", 1)[-1]
            if event == "start":
                if tag == "way":
                    way_refs = []
                    is_park = False
            else:
                if tag == "node":
                    nid = elem.attrib.get("id")
                    lon_s = elem.attrib.get("lon")
                    lat_s = elem.attrib.get("lat")
                    if nid and lon_s and lat_s:
                        try:
                            nodes[nid] = (float(lon_s), float(lat_s))
                        except ValueError:
                            pass
                    elem.clear()
                elif tag == "nd":
                    ref = elem.attrib.get("ref")
                    if ref:
                        way_refs.append(ref)
                    elem.clear()
                elif tag == "tag":
                    k = elem.attrib.get("k", "")
                    v = elem.attrib.get("v", "")
                    if (k, v) in park_tags:
                        is_park = True
                    elem.clear()
                elif tag == "way":
                    if is_park and len(way_refs) >= 4 and len(parks) < cap:
                        proj_pts: list[tuple[float, float]] = []
                        step = max(1, len(way_refs) // 32)
                        for r in way_refs[::step]:
                            pt = nodes.get(r)
                            if pt is not None:
                                dx, dy = lonlat_to_meters(pt[0], pt[1], origin_lon, origin_lat)
                                if math.isfinite(dx) and math.isfinite(dy):
                                    proj_pts.append((dx, dy))
                        cleaned_poly = clean_polygon(proj_pts)
                        if len(cleaned_poly) >= 3:
                            pts_flat: list[float] = []
                            for px, py in cleaned_poly:
                                pts_flat.append(round(px, 2))
                                pts_flat.append(round(py, 2))
                            parks.append({"pts": pts_flat})
                    way_refs = []
                    is_park = False
                    elem.clear()
    except (ET.ParseError, OSError, ValueError) as exc:
        print(f"[warn] OSM park extraction stopped early for {osm_path.name}: {exc}", file=sys.stderr)
        return parks
    finally:
        raw_fh.close()
    return parks


def convert_fcd_to_sumoviz(
    fcd_path: Path,
    net_data: Optional[NetData],
    *,
    name: str,
    description: str,
    scenario_tag: str,
    warmup_sec: float,
    seed_count: int,
    free_flow_speed: float,
    halting_threshold: float,
    max_records: int,
    osm_path: Optional[Path] = None,
    tomtom_snapshot: Optional[Path] = None,
    calibration_split: str = "in_sample",
) -> tuple[bytes, dict[str, object]]:
    frame_times = _make_array("f", 4)
    frame_offsets = _make_array("I", 4)
    frame_offsets.append(0)

    veh_ids = _make_array("I", 4)
    dx_arr = _make_array("f", 4)
    dy_arr = _make_array("f", 4)
    heading_arr = _make_array("H", 2)
    speed_arr = _make_array("H", 2)
    vtype_arr = _make_array("B", 1)

    veh_id_map: dict[str, int] = {}
    next_veh_id = 1
    total_records = 0
    truncated = False
    skipped_rows = 0
    max_speed_seen = 0.0
    lane_speed_sum: dict[str, float] = {}
    lane_speed_cnt: dict[str, int] = {}
    lane_bucket_sum: dict[str, dict[int, float]] = {}
    lane_bucket_cnt: dict[str, dict[int, int]] = {}

    # Coordinate mode & centering state
    fcd_has_direct_lonlat: Optional[bool] = None
    coord_mode = net_data.coord_mode if net_data is not None else "local_xy"
    origin_lon = net_data.origin_lon if net_data is not None else 0.0
    origin_lat = net_data.origin_lat if net_data is not None else 0.0
    anchor_x = net_data.center_x if net_data is not None else 0.0
    anchor_y = net_data.center_y if net_data is not None else 0.0
    anchor_initialized = net_data is not None
    sum_dx = 0.0
    sum_dy = 0.0
    count_for_mean = 0
    lanes_out: list[dict[str, object]] = list(net_data.lanes) if net_data is not None else []
    warned_unaligned_lanes = False

    def _project_point(
        has_lonlat: bool, raw_a: float, raw_b: float
    ) -> Optional[tuple[float, float]]:
        nonlocal fcd_has_direct_lonlat, coord_mode, origin_lon, origin_lat
        nonlocal anchor_x, anchor_y, anchor_initialized, lanes_out, warned_unaligned_lanes

        if has_lonlat:
            if fcd_has_direct_lonlat is None:
                fcd_has_direct_lonlat = True
                if net_data is None or net_data.coord_mode != "wgs84":
                    coord_mode = "wgs84"
                    origin_lon = raw_a
                    origin_lat = raw_b
                    if lanes_out and not warned_unaligned_lanes:
                        warned_unaligned_lanes = True
                        print(
                            "[warn] FCD has direct lon/lat while .net.xml lacks valid projection; "
                            "omitting unaligned lanes.",
                            file=sys.stderr,
                        )
                        lanes_out = []
            return lonlat_to_meters(raw_a, raw_b, origin_lon, origin_lat)

        if fcd_has_direct_lonlat is None:
            fcd_has_direct_lonlat = False

        if net_data is not None and net_data.coord_mode == "wgs84" and net_data.xy_to_lonlat is not None:
            ll = net_data.xy_to_lonlat(raw_a, raw_b)
            if ll is None:
                return None
            return lonlat_to_meters(ll[0], ll[1], origin_lon, origin_lat)

        if not anchor_initialized:
            anchor_x = raw_a
            anchor_y = raw_b
            anchor_initialized = True
        return raw_a - anchor_x, raw_b - anchor_y

    raw_fh, safe_stream = _open_xml_safe(fcd_path)
    try:
        root: Optional[ET.Element] = None
        frame_rows: list[tuple[str, float, float, bool, float, float, Optional[str], Optional[str]]] = []
        current_time: Optional[float] = None

        for event, elem in ET.iterparse(safe_stream, events=("start", "end")):
            if root is None and event == "start":
                root = elem

            tag = elem.tag.rsplit("}", 1)[-1]
            if event == "start":
                if tag == "timestep":
                    frame_rows.clear()
                    t_str = elem.attrib.get("time")
                    if t_str is not None:
                        try:
                            t_val = float(t_str)
                            current_time = t_val if math.isfinite(t_val) else None
                        except ValueError:
                            current_time = None
                    else:
                        current_time = None
            else:
                if tag in ("vehicle", "person"):
                    veh_id_str = elem.attrib.get("id", "")
                    if not veh_id_str:
                        skipped_rows += 1
                        elem.clear()
                        continue

                    lon_s = elem.attrib.get("lon")
                    lat_s = elem.attrib.get("lat")
                    if lon_s is not None and lat_s is not None:
                        try:
                            raw_a = float(lon_s)
                            raw_b = float(lat_s)
                            has_ll = True
                        except ValueError:
                            skipped_rows += 1
                            elem.clear()
                            continue
                    else:
                        x_s = elem.attrib.get("x")
                        y_s = elem.attrib.get("y")
                        if x_s is None or y_s is None:
                            skipped_rows += 1
                            elem.clear()
                            continue
                        try:
                            raw_a = float(x_s)
                            raw_b = float(y_s)
                            has_ll = False
                        except ValueError:
                            skipped_rows += 1
                            elem.clear()
                            continue

                    if not (math.isfinite(raw_a) and math.isfinite(raw_b)):
                        skipped_rows += 1
                        elem.clear()
                        continue

                    try:
                        angle = float(elem.attrib.get("angle", "0"))
                    except ValueError:
                        angle = 0.0
                    try:
                        speed = float(elem.attrib.get("speed", "0"))
                    except ValueError:
                        speed = 0.0
                    if not math.isfinite(speed) or speed < 0.0:
                        speed = 0.0

                    t_attr = elem.attrib.get("type") or ("pedestrian" if tag == "person" else None)
                    lane_attr = elem.attrib.get("lane") if tag == "vehicle" else None
                    frame_rows.append(
                        (veh_id_str, raw_a, raw_b, has_ll, angle, speed, t_attr, lane_attr)
                    )
                    elem.clear()

                elif tag == "timestep":
                    if current_time is not None:
                        if total_records + len(frame_rows) > max_records or len(frame_times) >= MAX_FRAMES:
                            truncated = True
                            elem.clear()
                            if root is not None:
                                root.clear()
                            break

                        frame_times.append(current_time)
                        post_warmup = current_time >= max(0.0, warmup_sec)
                        b_idx = int(current_time // 60)
                        for veh_id_str, raw_a, raw_b, has_ll, angle, speed, type_attr, lane_attr in frame_rows:
                            projected = _project_point(has_ll, raw_a, raw_b)
                            if projected is None or not (
                                math.isfinite(projected[0]) and math.isfinite(projected[1])
                            ):
                                skipped_rows += 1
                                continue

                            num_id = veh_id_map.get(veh_id_str)
                            if num_id is None:
                                num_id = next_veh_id
                                next_veh_id += 1
                                veh_id_map[veh_id_str] = num_id

                            dx, dy = projected
                            vt_code = classify_vtype(type_attr, veh_id_str)
                            veh_ids.append(num_id)
                            dx_arr.append(dx)
                            dy_arr.append(dy)
                            heading_arr.append(encode_heading_u16(angle))
                            speed_arr.append(encode_speed_u16(speed))
                            vtype_arr.append(vt_code)
                            total_records += 1

                            # Only aggregate motorized classes (car/bus/truck) to align with TomTom probe speeds
                            if post_warmup and vt_code in (0, 1, 2) and lane_attr and not lane_attr.startswith(":"):
                                lane_speed_sum[lane_attr] = lane_speed_sum.get(lane_attr, 0.0) + speed
                                lane_speed_cnt[lane_attr] = lane_speed_cnt.get(lane_attr, 0) + 1
                                bs = lane_bucket_sum.setdefault(lane_attr, {})
                                bc = lane_bucket_cnt.setdefault(lane_attr, {})
                                bs[b_idx] = bs.get(b_idx, 0.0) + speed
                                bc[b_idx] = bc.get(b_idx, 0) + 1

                            if speed > max_speed_seen:
                                max_speed_seen = speed
                            if net_data is None and coord_mode == "local_xy":
                                sum_dx += dx
                                sum_dy += dy
                                count_for_mean += 1

                        frame_offsets.append(total_records)
                    frame_rows.clear()
                    current_time = None
                    elem.clear()
                    if root is not None:
                        root.clear()
    finally:
        raw_fh.close()

    # Center local_xy simulations without .net.xml around FCD mean coordinates.
    if net_data is None and coord_mode == "local_xy" and count_for_mean > 0:
        mean_dx = sum_dx / count_for_mean
        mean_dy = sum_dy / count_for_mean
        if abs(mean_dx) > 1e-6 or abs(mean_dy) > 1e-6:
            for i in range(total_records):
                dx_arr[i] = dx_arr[i] - mean_dx
                dy_arr[i] = dy_arr[i] - mean_dy

    frame_count = len(frame_times)
    dt = _compute_median_dt(frame_times)
    duration = float(frame_times[-1] - frame_times[0]) if frame_count >= 2 else float(frame_count * dt)
    eff_free_flow = (
        free_flow_speed
        if free_flow_speed > 0.0
        else max(13.89, min(36.0, max_speed_seen * 1.05))
    )

    manifest: dict[str, object] = {
        "schemaVersion": SUMOVIZ_SCHEMA_VERSION,
        "name": name,
        "description": description,
        "scenarioTag": scenario_tag,
        "coordMode": coord_mode,
        "originLon": origin_lon,
        "originLat": origin_lat,
        "dt": dt,
        "duration": duration,
        "warmupSec": max(0.0, warmup_sec),
        "seedCount": max(1, seed_count),
        "freeFlowSpeedMps": eff_free_flow,
        "haltingThresholdMps": max(0.0, halting_threshold),
        "vTypes": list(VTYPE_NAMES),
    }
    flags = 0
    if lanes_out:
        enriched_lanes: list[dict[str, object]] = []
        for lane_obj in lanes_out:
            copy_obj = dict(lane_obj)
            lid = str(copy_obj.get("id", ""))
            cnt = lane_speed_cnt.get(lid, 0)
            if copy_obj.get("motorized") is not False and cnt >= 3:
                copy_obj["simSpeedMps"] = round(lane_speed_sum[lid] / cnt, 2)
                copy_obj["simSampleCount"] = cnt
            enriched_lanes.append(copy_obj)
        lanes_out = enriched_lanes

        if tomtom_snapshot is not None:
            if not tomtom_snapshot.is_file():
                raise FileNotFoundError(f"TomTom snapshot not found: {tomtom_snapshot}")
            if coord_mode != "wgs84":
                print(
                    "[warn] Skipping TomTom snapshot matching (network coordMode is local_xy, not wgs84).",
                    file=sys.stderr,
                )
            else:
                _script_dir = str(Path(__file__).resolve().parent)
                if _script_dir not in sys.path:
                    sys.path.insert(0, _script_dir)
                from tomtom_calibrator import (
                    _is_finite_num,
                    compute_calibration_summary,
                    load_tomtom_snapshot,
                    match_tomtom_to_lanes_detailed,
                )

                snap = load_tomtom_snapshot(tomtom_snapshot)
                raw_segments = snap.get("segments", [])
                if not isinstance(raw_segments, list):
                    raise ValueError(f"TomTom snapshot segments must be a list: {tomtom_snapshot}")
                lane_matches, rejection_counts = match_tomtom_to_lanes_detailed(
                    lanes_out, raw_segments, origin_lon, origin_lat
                )
                for lane_obj in lanes_out:
                    m = lane_matches.get(str(lane_obj.get("id", "")))
                    if m is not None:
                        lane_obj["obsSpeedMps"] = m["obsSpeedMps"]
                        lane_obj["obsFreeFlowMps"] = m["obsFreeFlowMps"]
                        lane_obj["obsConfidence"] = m["obsConfidence"]
                        if m.get("obsClosure"):
                            lane_obj["obsClosure"] = True

                half_drift_kmh: Optional[float] = None
                half_abs_drift_kmh: Optional[float] = None
                if frame_count >= 2:
                    t_start = max(frame_times[0], max(0.0, warmup_sec))
                    t_end = frame_times[-1]
                    if t_end - t_start >= 120.0:
                        mid_b = round(((t_start + t_end) * 0.5) / 60.0)
                        drifts: list[float] = []
                        for lid in lane_matches:
                            bs = lane_bucket_sum.get(lid)
                            bc = lane_bucket_cnt.get(lid)
                            if not bs or not bc:
                                continue
                            h1_s = sum(v for k, v in bs.items() if k < mid_b)
                            h1_c = sum(v for k, v in bc.items() if k < mid_b)
                            h2_s = sum(v for k, v in bs.items() if k >= mid_b)
                            h2_c = sum(v for k, v in bc.items() if k >= mid_b)
                            if h1_c >= 3 and h2_c >= 3:
                                drifts.append(((h2_s / h2_c) - (h1_s / h1_c)) * 3.6)
                        if drifts:
                            half_drift_kmh = round(sum(drifts) / len(drifts), 2)
                            half_abs_drift_kmh = round(sum(abs(d) for d in drifts) / len(drifts), 2)

                allowed_splits = {"in_sample", "spatial_holdout", "temporal_holdout", "live_uncalibrated"}
                raw_split = str(snap.get("split", calibration_split))
                safe_split = raw_split if raw_split in allowed_splits else calibration_split
                raw_req = snap.get("probesRequested", len(raw_segments))
                raw_mat = snap.get("probesMatched", len(raw_segments))
                probes_req = max(len(raw_segments), int(raw_req)) if _is_finite_num(raw_req) else len(raw_segments)  # type: ignore[arg-type]
                probes_mat = min(len(raw_segments), max(0, int(raw_mat))) if _is_finite_num(raw_mat) else len(raw_segments)  # type: ignore[arg-type]
                manifest["calibration"] = compute_calibration_summary(
                    lanes_out,
                    source=str(snap.get("source", "tomtom-flow")),
                    captured_at=str(snap.get("capturedAt", "")),
                    probes_requested=probes_req,
                    probes_matched=probes_mat,
                    split=safe_split,
                    rejection_counts=rejection_counts,
                    half_run_drift_kmh=half_drift_kmh,
                    half_run_abs_drift_kmh=half_abs_drift_kmh,
                    single_seed_warning=(seed_count <= 1),
                )

        net_manifest: dict[str, object] = {"lanes": lanes_out}
        if net_data is not None and net_data.junctions:
            net_manifest["junctions"] = net_data.junctions
        if net_data is not None and net_data.crosswalks:
            net_manifest["crosswalks"] = net_data.crosswalks
        if net_data is not None and net_data.signals:
            net_manifest["signals"] = net_data.signals
        if net_data is not None and net_data.stop_lines:
            net_manifest["stopLines"] = net_data.stop_lines
        if net_data is not None and net_data.tl_logics:
            net_manifest["tlLogics"] = net_data.tl_logics
        if osm_path is not None and osm_path.is_file() and coord_mode == "wgs84":
            parks_out = extract_osm_parks(osm_path, origin_lon, origin_lat)
            if parks_out:
                net_manifest["parks"] = parks_out
        manifest["network"] = net_manifest
        flags = 1

    manifest_bytes = json.dumps(manifest, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(manifest_bytes) > MAX_MANIFEST_BYTES:
        raise ValueError(
            f"Manifest exceeds 64 MiB browser cap ({len(manifest_bytes)} bytes). Reduce network lane count."
        )

    header = struct.pack(
        "<4sHHII",
        SUMOVIZ_MAGIC,
        SUMOVIZ_SCHEMA_VERSION,
        flags,
        len(manifest_bytes),
        frame_count,
    )

    out = bytearray()
    out += header
    out += manifest_bytes
    out += b"\x00" * _pad4_len(len(manifest_bytes))
    out += _array_to_le_bytes(frame_times)
    out += _array_to_le_bytes(frame_offsets)
    out += _array_to_le_bytes(veh_ids)
    out += _array_to_le_bytes(dx_arr)
    out += _array_to_le_bytes(dy_arr)
    out += _array_to_le_bytes(heading_arr)
    out += _array_to_le_bytes(speed_arr)
    out += _array_to_le_bytes(vtype_arr)
    out += b"\x00" * _pad4_len(total_records)

    stats: dict[str, object] = {
        "coordMode": coord_mode,
        "originLon": origin_lon,
        "originLat": origin_lat,
        "frameCount": frame_count,
        "totalRecords": total_records,
        "uniqueVehicles": len(veh_id_map),
        "laneCount": len(lanes_out),
        "dt": dt,
        "duration": duration,
        "skippedRows": skipped_rows,
        "truncatedAtCap": truncated,
        "uncompressedBytes": len(out),
    }
    return bytes(out), stats


def _build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="Convert SUMO .fcd.xml(.gz) + optional .net.xml(.gz) into a .sumoviz v1 binary bundle."
    )
    p.add_argument("--net", type=Path, default=None, help="Optional SUMO .net.xml or .net.xml.gz file.")
    p.add_argument("--fcd", type=Path, required=True, help="Input SUMO .fcd.xml or .fcd.xml.gz file.")
    p.add_argument("-o", "--output", type=Path, required=True, help="Output .sumoviz path.")
    p.add_argument("--name", type=str, default=None, help="Scenario display name.")
    p.add_argument(
        "--description",
        type=str,
        default="Converted locally with tools/sumo_to_sumoviz.py.",
        help="Short scenario description.",
    )
    p.add_argument("--scenario-tag", type=str, default="", help="Optional scenario label (e.g. 'Baseline').")
    p.add_argument("--warmup", type=float, default=0.0, help="Warm-up duration excluded from KPIs (seconds).")
    p.add_argument("--seed-count", type=int, default=1, help="Number of random seeds represented (default: 1).")
    p.add_argument(
        "--free-flow-speed",
        type=float,
        default=0.0,
        help="Free-flow reference speed in m/s (0 = auto-infer from data, min 13.89 m/s).",
    )
    p.add_argument(
        "--halting-threshold",
        type=float,
        default=0.1,
        help="Speed threshold in m/s below which a vehicle counts as halted (default: 0.1).",
    )
    p.add_argument(
        "--max-records",
        type=int,
        default=DEFAULT_MAX_RECORDS,
        help=f"Maximum vehicle-step records to emit at clean frame boundaries (default: {DEFAULT_MAX_RECORDS:,}).",
    )
    p.add_argument("--osm", type=Path, default=None, help="Optional OSM XML(.gz) file to extract green areas/parks.")
    p.add_argument(
        "--tomtom-snapshot",
        type=Path,
        default=None,
        help="Optional TomTom Flow snapshot JSON for lane-level observation matching and calibration metrics.",
    )
    p.add_argument(
        "--calibration-split",
        default="in_sample",
        choices=("in_sample", "spatial_holdout", "temporal_holdout"),
        help="Evaluation split label stored in manifest.calibration (default: in_sample).",
    )
    p.add_argument("--gzip", action="store_true", help="Gzip-compress output payload (auto-detected by SUMO Lens).")
    return p


def main(argv: Optional[list[str]] = None) -> int:
    parser = _build_arg_parser()
    args = parser.parse_args(argv)

    if args.max_records <= 0:
        print("[error] --max-records must be positive.", file=sys.stderr)
        return 2
    if not args.fcd.is_file():
        print(f"[error] FCD file not found: {args.fcd}", file=sys.stderr)
        return 2
    if args.net is not None and not args.net.is_file():
        print(f"[error] Network file not found: {args.net}", file=sys.stderr)
        return 2
    if args.tomtom_snapshot is not None and not args.tomtom_snapshot.is_file():
        print(f"[error] TomTom snapshot not found: {args.tomtom_snapshot}", file=sys.stderr)
        return 2

    scenario_name = args.name or re.sub(
        r"(?:\.fcd)?\.xml(?:\.gz)?$", "", args.fcd.name, flags=re.IGNORECASE
    )

    try:
        net_data = parse_net_xml(args.net) if args.net is not None else None
        payload, stats = convert_fcd_to_sumoviz(
            args.fcd,
            net_data,
            name=scenario_name,
            description=args.description,
            scenario_tag=args.scenario_tag,
            warmup_sec=args.warmup,
            seed_count=args.seed_count,
            free_flow_speed=args.free_flow_speed,
            halting_threshold=args.halting_threshold,
            max_records=args.max_records,
            osm_path=args.osm,
            tomtom_snapshot=args.tomtom_snapshot,
            calibration_split=args.calibration_split,
        )
    except (ValueError, FileNotFoundError) as exc:
        print(f"[error] {exc}", file=sys.stderr)
        return 1

    final_bytes = gzip.compress(payload, compresslevel=6, mtime=0) if args.gzip else payload
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = args.output.with_suffix(args.output.suffix + ".tmp")
    tmp_path.write_bytes(final_bytes)
    tmp_path.replace(args.output)

    if stats["truncatedAtCap"]:
        print(
            f"[warn] Reached --max-records={args.max_records:,}; stopped cleanly at frame boundary "
            f"({stats['frameCount']} frames, {stats['totalRecords']:,} records).",
            file=sys.stderr,
        )
    if stats["skippedRows"]:
        print(f"[warn] Skipped {stats['skippedRows']} invalid/non-finite rows.", file=sys.stderr)

    ratio = (len(final_bytes) / len(payload)) * 100.0 if payload else 0.0
    print(
        f"Wrote {args.output} ({len(final_bytes):,} bytes"
        + (f", gzip {ratio:.1f}% of {len(payload):,} B" if args.gzip else "")
        + f") | mode={stats['coordMode']} | frames={stats['frameCount']} "
        f"| records={stats['totalRecords']:,} | vehicles={stats['uniqueVehicles']:,} "
        f"| lanes={stats['laneCount']:,} | dt={stats['dt']:.3g}s | duration={stats['duration']:.1f}s"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
