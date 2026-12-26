#!/usr/bin/env python3
"""
SUMO Lens — One-command OSM Area / Preset / Scenario -> Real Eclipse SUMO -> .sumoviz Runner.

Reproduces the core `osmWebWizard.py` pipeline (OSM bbox fetch -> netconvert -> multi-class
randomTrips.py -> sumo CLI -> tools/sumo_to_sumoviz.py) with optional causal A/B comparison
(static fixed-time signals vs. actuated signals over identical routes and seed).

Examples:
  # 1. Real OSM Midtown NYC with A/B fixed-time vs actuated comparison
  python3 tools/sumo_osm_wizard.py --bbox=-73.9872,40.7524,-73.9794,40.7572 \
    --vehicles car,bus,truck,bike --demand medium --end 180 --ab-compare --gzip \
    -o public/samples/nyc.sumoviz

  # 2. Portable recipe exported from the SUMO Lens web app OSM Area Wizard
  python3 tools/sumo_osm_wizard.py --recipe scenario.sumolens.json --gzip -o out/

  # 3. Offline 3x3 synthetic arterial grid (zero network needed)
  python3 tools/sumo_osm_wizard.py --preset grid -o public/samples/real-sumo-grid.sumoviz --gzip

  # 4. Existing osmWebWizard.py .sumocfg or .net.xml(.gz)
  python3 tools/sumo_osm_wizard.py --sumocfg path/to/osm.sumocfg --net-for-cfg path/to/osm.net.xml.gz -o run.sumoviz --gzip
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CONVERTER = REPO_ROOT / "tools" / "sumo_to_sumoviz.py"

MAX_OSM_DOWNLOAD_BYTES = 64 * 1024 * 1024
MAX_BBOX_AREA_KM2 = 25.0
R_EARTH = 6378137.0

VALID_VEHICLES = ("car", "bus", "truck", "bike", "pedestrian", "rail")
DEMAND_PERIOD_BASE = {
    "light": 4.2,
    "medium": 2.4,
    "heavy": 1.35,
}
VEHICLE_SHARE_MULTIPLIER = {
    "car": 1.0,
    "bus": 8.0,
    "truck": 7.0,
    "bike": 4.5,
    "pedestrian": 2.8,
    "rail": 7.5,
}
VEHICLE_SPECS = {
    "car": ("passenger", "veh", "car"),
    "bus": ("bus", "bus", "bus"),
    "truck": ("truck", "truck", "truck"),
    "bike": ("bicycle", "bike", "bike"),
    "pedestrian": ("pedestrian", "ped", "pedestrian"),
    "rail": ("tram", "tram", "rail"),
}


def _find_sumo_tool(name: str) -> str | None:
    on_path = shutil.which(name)
    if on_path:
        return on_path
    sumo_home = os.environ.get("SUMO_HOME")
    for candidate in (
        Path(sumo_home) / "tools" / name if sumo_home else None,
        Path("/usr/share/sumo/tools") / name,
        Path("/usr/local/share/sumo/tools") / name,
    ):
        if candidate and candidate.is_file():
            return str(candidate)
    return None


def _run(cmd: list[str], cwd: Path | None = None, capture: bool = False) -> subprocess.CompletedProcess[str]:
    print(f"[sumo-lens] $ {' '.join(cmd)}")
    if capture:
        proc = subprocess.run(cmd, cwd=str(cwd) if cwd else None, text=True, capture_output=True)
        if proc.returncode != 0:
            if proc.stdout:
                print(proc.stdout, file=sys.stderr)
            if proc.stderr:
                print(proc.stderr, file=sys.stderr)
            raise subprocess.CalledProcessError(proc.returncode, cmd, proc.stdout, proc.stderr)
        return proc
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, check=True, text=True)


def _slugify(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", name.strip().lower()).strip("-")
    return cleaned[:48] or "scenario"


def _parse_bbox(raw: str) -> tuple[float, float, float, float]:
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 4:
        raise ValueError(f"Expected bbox as W,S,E,N (4 numbers), got: {raw!r}")
    west, south, east, north = (float(p) for p in parts)
    if not all(math.isfinite(v) for v in (west, south, east, north)):
        raise ValueError("bbox coordinates must be finite numbers.")
    if not (-180.0 <= west < east <= 180.0 and -85.0 <= south < north <= 85.0):
        raise ValueError(f"Invalid bbox bounds: W={west}, S={south}, E={east}, N={north}")
    return west, south, east, north


def _bbox_area_km2(bbox: tuple[float, float, float, float]) -> float:
    west, south, east, north = bbox
    mid_lat = (south + north) * 0.5
    width_m = (east - west) * math.radians(1.0) * R_EARTH * max(1e-6, math.cos(math.radians(mid_lat)))
    height_m = (north - south) * math.radians(1.0) * R_EARTH
    return max(0.0, (width_m * height_m) / 1_000_000.0)


def _parse_vehicles(raw: str) -> list[str]:
    items = [p.strip().lower() for p in raw.split(",") if p.strip()]
    out: list[str] = []
    for item in items:
        if item in ("passenger", "cars"):
            item = "car"
        elif item in ("buses",):
            item = "bus"
        elif item in ("trucks",):
            item = "truck"
        elif item in ("bicycle", "bikes", "bicycles"):
            item = "bike"
        elif item in ("ped", "peds", "pedestrians", "person", "walker"):
            item = "pedestrian"
        elif item in ("tram", "train", "metro", "subway", "lightrail"):
            item = "rail"
        if item not in VALID_VEHICLES:
            raise ValueError(f"Unknown vehicle class {item!r}. Allowed: {', '.join(VALID_VEHICLES)}")
        if item not in out:
            out.append(item)
    return out or ["car"]


def _download_stream_to_file(url: str, out_path: Path, timeout: int = 35) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "SUMO-Lens/1.0 (+https://github.com/Safadiyazan/sumo-lens)"})
    total = 0
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} from {url}")
        with out_path.open("wb") as fh:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_OSM_DOWNLOAD_BYTES:
                    raise RuntimeError(f"OSM response exceeded {MAX_OSM_DOWNLOAD_BYTES // (1024 * 1024)} MB safety cap.")
                fh.write(chunk)
    if total < 200:
        raise RuntimeError(f"OSM response too small ({total} bytes) from {url}")


def _download_osm_bbox(bbox: tuple[float, float, float, float], out_osm_path: Path, work_dir: Path) -> Path:
    west, south, east, north = bbox
    errors: list[str] = []

    # 1. Direct OpenStreetMap API v0.6 (fast & reliable for <25 km² urban boxes)
    osm_api_url = f"https://api.openstreetmap.org/api/0.6/map?bbox={west:.6f},{south:.6f},{east:.6f},{north:.6f}"
    try:
        print(f"[sumo-lens] Fetching OSM map via API v0.6: {osm_api_url}")
        _download_stream_to_file(osm_api_url, out_osm_path, timeout=30)
        print(f"[sumo-lens] Downloaded {out_osm_path.stat().st_size:,} bytes of OSM XML.")
        return out_osm_path
    except (urllib.error.URLError, TimeoutError, RuntimeError, OSError) as exc:
        errors.append(f"OSM API v0.6: {exc}")

    # 2. Fallback to Eclipse SUMO osmGet.py against Overpass mirrors
    osm_get = _find_sumo_tool("osmGet.py")
    if osm_get:
        for mirror in (
            "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
            "https://overpass-api.de/api/interpreter",
        ):
            try:
                _run([
                    sys.executable,
                    osm_get,
                    f"-b={west:.6f},{south:.6f},{east:.6f},{north:.6f}",
                    "-p", "osm",
                    "-d", str(work_dir),
                    "-u", mirror,
                    "-z",
                ])
                gz_path = work_dir / "osm_bbox.osm.xml.gz"
                xml_path = work_dir / "osm_bbox.osm.xml"
                if gz_path.is_file() and gz_path.stat().st_size > 200:
                    return gz_path
                if xml_path.is_file() and xml_path.stat().st_size > 200:
                    return xml_path
                errors.append(f"osmGet ({mirror}): empty output")
            except (subprocess.CalledProcessError, OSError) as exc:
                errors.append(f"osmGet ({mirror}): {exc}")

    raise RuntimeError("Failed to download OSM area:\n  - " + "\n  - ".join(errors))


def _build_osm_network(
    osm_path: Path,
    out_net: Path,
    tls_type: str,
    include_pedestrians: bool = False,
    include_rail: bool = False,
) -> Path:
    netconvert = shutil.which("netconvert")
    if not netconvert:
        raise RuntimeError("netconvert not found on PATH. Install Eclipse SUMO.")

    # Exclude raw OSM heavy-rail and footway geometries that trigger SUMO 1.18 getConvAngle assertions
    # around dense station hubs (e.g. Zurich HB). Street trams stay when include_rail is True, and
    # --sidewalks.guess / --crossings.guess / --walkingareas synthesize clean pedestrian infrastructure.
    remove_vclasses = ["rail", "rail_urban", "rail_electric", "ship", "pedestrian"]
    if not include_rail:
        remove_vclasses.append("tram")

    cmd = [
        netconvert,
        "--osm-files", str(osm_path),
        "-o", str(out_net),
        "--geometry.remove",
        "--roundabouts.guess",
        "--ramps.guess",
        "--junctions.join",
        "--tls.guess-signals",
        "--tls.discard-simple",
        "--tls.join",
        "--tls.default-type", tls_type,
        "--tls.green.time", "31" if tls_type == "static" else "24",
        "--output.original-names",
        "--output.street-names",
        "--junctions.corner-detail", "5",
        "--remove-edges.by-vclass", ",".join(remove_vclasses),
        "--keep-edges.components", "1",
        "--no-turnarounds.tls", "true",
    ]
    if include_pedestrians:
        cmd.extend(["--sidewalks.guess", "--crossings.guess", "--walkingareas"])
    _run(cmd)
    return out_net


def _generate_grid_network(work_dir: Path, grid_number: int, length: int, lanes: int, tls_type: str) -> Path:
    netgenerate = shutil.which("netgenerate")
    if not netgenerate:
        raise RuntimeError("netgenerate not found on PATH. Install Eclipse SUMO.")
    net_path = work_dir / f"grid_{tls_type}.net.xml"
    _run([
        netgenerate,
        "--grid",
        f"--grid.number={grid_number}",
        f"--grid.length={length}",
        f"--default.lanenumber={lanes}",
        "--default.speed=13.89",
        "--tls.guess=true",
        f"--tls.default-type={tls_type}",
        "--no-turnarounds=true",
        "-o", str(net_path),
    ])
    return net_path


def _write_vtypes(work_dir: Path) -> Path:
    vtypes_path = work_dir / "vtypes.add.xml"
    vtypes_path.write_text(
        """<?xml version="1.0" encoding="UTF-8"?>
<additional>
  <vType id="car" vClass="passenger" length="5.0" minGap="2.5" maxSpeed="13.89" accel="2.6" decel="4.5" sigma="0.5"/>
  <vType id="bus" vClass="bus" length="12.0" minGap="3.0" maxSpeed="11.1" accel="1.5" decel="3.5" sigma="0.4"/>
  <vType id="truck" vClass="truck" length="7.1" minGap="3.0" maxSpeed="11.1" accel="1.4" decel="3.5" sigma="0.4"/>
  <vType id="bike" vClass="bicycle" length="1.6" minGap="1.2" maxSpeed="5.6" accel="1.2" decel="3.0" sigma="0.5"/>
  <vType id="tram" vClass="tram" length="18.0" minGap="3.0" maxSpeed="13.89" accel="1.2" decel="2.5" sigma="0.2"/>
</additional>
""",
        encoding="utf-8",
    )
    return vtypes_path


def _generate_multiclass_routes(
    work_dir: Path,
    net_path: Path,
    vehicles: list[str],
    demand: str,
    end: int,
    seed: int,
    period_override: float | None = None,
) -> tuple[Path, list[Path]]:
    random_trips = _find_sumo_tool("randomTrips.py")
    if not random_trips:
        raise RuntimeError("randomTrips.py not found. Install sumo-tools or set SUMO_HOME.")

    vtypes_path = _write_vtypes(work_dir)
    base_period = period_override if period_override is not None else DEMAND_PERIOD_BASE[demand]
    route_files: list[Path] = []

    for idx, cls in enumerate(vehicles):
        vclass, prefix, _ = VEHICLE_SPECS[cls]
        period = round(base_period * VEHICLE_SHARE_MULTIPLIER[cls], 2)
        trips_path = work_dir / f"trips_{cls}.xml"
        rou_path = work_dir / f"routes_{cls}.rou.xml"

        if cls == "pedestrian":
            cmd = [
                sys.executable,
                random_trips,
                "-n", str(net_path),
                "-o", str(trips_path),
                "-r", str(rou_path),
                "-b", "0",
                "-e", str(end),
                "-p", str(period),
                "--seed", str(seed + idx * 17),
                "--pedestrians",
                "--prefix", "ped",
                "--min-distance", "40",
                "--max-distance", "800",
                "--validate",
            ]
        elif cls == "rail":
            cmd = [
                sys.executable,
                random_trips,
                "-n", str(net_path),
                "-o", str(trips_path),
                "-r", str(rou_path),
                "-b", "0",
                "-e", str(end),
                "-p", str(period),
                "--seed", str(seed + idx * 17),
                "--vehicle-class", "tram",
                "--vclass", "tram",
                "--prefix", "tram",
                "--trip-attributes", 'departLane="best"',
                "--remove-loops",
                "--min-distance", "80",
                "--validate",
            ]
        else:
            trip_attrs = 'departLane="best"'
            cmd = [
                sys.executable,
                random_trips,
                "-n", str(net_path),
                "-o", str(trips_path),
                "-r", str(rou_path),
                "-b", "0",
                "-e", str(end),
                "-p", str(period),
                "--seed", str(seed + idx * 17),
                "--vehicle-class", vclass,
                "--vclass", vclass,
                "--prefix", prefix,
                "--trip-attributes", trip_attrs,
                "--fringe-start-attributes", 'departSpeed="max"',
                "--fringe-factor", "5",
                "--remove-loops",
                "--validate",
            ]
            if cls == "bike":
                cmd.extend(["--max-distance", "4000"])
            else:
                cmd.extend(["--min-distance", "120"])

        # Some compact urban OSM extracts may lack edges for a secondary vClass (e.g. bicycle/tram); skip gracefully.
        proc = subprocess.run(cmd, cwd=str(work_dir), text=True, capture_output=True)
        if proc.returncode == 0 and rou_path.is_file() and rou_path.stat().st_size > 120:
            route_files.append(rou_path)
            print(f"[sumo-lens] Generated {cls} routes ({rou_path.stat().st_size:,} B, period={period}s).")
        else:
            err_hint = (proc.stderr or proc.stdout or "").strip().splitlines()
            tail = err_hint[-1] if err_hint else "no output"
            if cls == "car":
                retry_cmd = [
                    sys.executable,
                    random_trips,
                    "-n", str(net_path),
                    "-o", str(trips_path),
                    "-r", str(rou_path),
                    "-b", "0",
                    "-e", str(end),
                    "-p", str(period),
                    "--seed", str(seed),
                    "--validate",
                    "--fringe-factor", "5",
                ]
                _run(retry_cmd, cwd=work_dir)
                if rou_path.is_file() and rou_path.stat().st_size > 120:
                    route_files.append(rou_path)
            else:
                print(f"[warn] Skipping class '{cls}' ({tail}).", file=sys.stderr)

    if not route_files:
        raise RuntimeError("No valid vehicle routes could be generated for the selected network/bbox.")
    return vtypes_path, route_files


def _run_sumo_and_report(
    sumo_bin: str,
    net_path: Path | None,
    route_files: list[Path],
    vtypes_path: Path | None,
    fcd_path: Path,
    end: int,
    step_length: float,
    seed: int,
    sumocfg: Path | None = None,
    extra_args: list[str] | None = None,
) -> int:
    # Always run SUMO Krauss physics at <= 0.5s (tau=1.0s) to prevent numerical collisions,
    # while sampling FCD output at the requested step_length via --fcd-output.period.
    phys_step = min(0.5, step_length)
    fcd_period_args = ["--device.fcd.period", str(step_length)] if step_length > phys_step else []

    if sumocfg is not None:
        cmd = [
            sumo_bin,
            "-c", str(sumocfg.resolve()),
            "--end", str(end),
            "--step-length", str(phys_step),
            "--seed", str(seed),
            "--fcd-output", str(fcd_path),
            *fcd_period_args,
            "--collision.action", "warn",
            "--no-step-log", "true",
        ]
    else:
        assert net_path is not None
        cmd = [
            sumo_bin,
            "-n", str(net_path),
            "-r", ",".join(str(r) for r in route_files),
            "--begin", "0",
            "--end", str(end),
            "--step-length", str(phys_step),
            "--seed", str(seed),
            "--fcd-output", str(fcd_path),
            *fcd_period_args,
            "--collision.action", "warn",
            "--no-step-log", "true",
            "--ignore-route-errors", "true",
        ]
        if vtypes_path is not None:
            cmd.extend(["-a", str(vtypes_path)])
    if extra_args:
        cmd.extend(extra_args)
    proc = _run(cmd, capture=True)
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    collisions = sum(1 for line in combined.splitlines() if "collision" in line.lower() and "warning" in line.lower())
    print(f"[sumo-lens] SUMO run finished: {collisions} collision warning(s).")
    return collisions


def _resolve_ab_paths(output: Path, ab_compare: bool, slug: str) -> tuple[Path, Path | None]:
    if not ab_compare:
        if output.suffix == "" and not output.exists():
            return output / f"{slug}.sumoviz", None
        if output.is_dir():
            return output / f"{slug}.sumoviz", None
        return output, None

    if output.name.endswith(".sumoviz.gz"):
        stem = output.name[:-11]
        base_out = output.with_name(f"{stem}-baseline.sumoviz")
        intv_out = output.with_name(f"{stem}-intervention.sumoviz")
        return base_out, intv_out
    if output.suffix == ".sumoviz":
        stem = output.stem
        base_out = output.with_name(f"{stem}-baseline.sumoviz")
        intv_out = output.with_name(f"{stem}-intervention.sumoviz")
        return base_out, intv_out
    output.mkdir(parents=True, exist_ok=True)
    return output / f"{slug}-baseline.sumoviz", output / f"{slug}-intervention.sumoviz"


def _write_sumocfg(out_dir: Path, net_name: str, route_names: list[str], end: int, step_length: float) -> Path:
    from xml.sax.saxutils import quoteattr

    cfg_path = out_dir / "osm.sumocfg"
    cfg_path.write_text(
        f"""<?xml version="1.0" encoding="UTF-8"?>
<sumoConfiguration>
  <input>
    <net-file value={quoteattr(net_name)}/>
    <route-files value={quoteattr(','.join(route_names))}/>
    <additional-files value="vtypes.add.xml"/>
  </input>
  <time>
    <begin value="0"/>
    <end value="{end}"/>
    <step-length value="{step_length}"/>
  </time>
  <processing>
    <ignore-route-errors value="true"/>
    <collision.action value="warn"/>
  </processing>
  <output>
    <fcd-output value="fcd.xml"/>
  </output>
</sumoConfiguration>
""",
        encoding="utf-8",
    )
    return cfg_path


def _convert_to_sumoviz(
    fcd_path: Path,
    net_path: Path | None,
    out_path: Path,
    name: str,
    scenario_tag: str,
    warmup: float,
    use_gzip: bool,
    free_flow_speed: float = 13.89,
    osm_path: Path | None = None,
) -> None:
    cmd = [
        sys.executable,
        str(CONVERTER),
        "--fcd", str(fcd_path),
        "-o", str(out_path),
        "--name", name,
        "--scenario-tag", scenario_tag,
        "--warmup", str(warmup),
        "--seed-count", "1",
        "--free-flow-speed", str(free_flow_speed),
    ]
    if net_path and net_path.is_file():
        cmd.extend(["--net", str(net_path)])
    if osm_path and osm_path.is_file():
        cmd.extend(["--osm", str(osm_path)])
    if use_gzip:
        cmd.append("--gzip")
    _run(cmd)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run Eclipse SUMO from an OSM bbox, recipe JSON, preset, .net.xml, or .sumocfg and export .sumoviz v1 bundle(s)."
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--bbox", default=None, help="OSM bounding box W,S,E,N (e.g. -73.9872,40.7524,-73.9794,40.7572).")
    src.add_argument("--recipe", type=Path, default=None, help="Scenario recipe JSON exported from SUMO Lens OSM Wizard.")
    src.add_argument("--preset", choices=["grid"], help="Generate a built-in synthetic arterial grid.")
    src.add_argument("--net", type=Path, help="Path to an existing SUMO .net.xml or .net.xml.gz network.")
    src.add_argument("--sumocfg", type=Path, help="Path to an existing .sumocfg (e.g. from osmWebWizard.py).")

    parser.add_argument("--net-for-cfg", type=Path, default=None, help="Explicit .net.xml(.gz) when using --sumocfg.")
    parser.add_argument("-o", "--output", type=Path, required=True, help="Output .sumoviz path (or directory for --ab-compare).")
    parser.add_argument("--name", default=None, help="Scenario display name inside SUMO Lens.")
    parser.add_argument("--scenario-tag", default="Real SUMO Run", help="Scenario badge label.")
    parser.add_argument("--vehicles", default="car,bus,truck,bike", help="Comma-separated classes: car,bus,truck,bike,pedestrian,rail.")
    parser.add_argument("--demand", choices=["light", "medium", "heavy"], default="medium", help="Traffic demand density preset.")
    parser.add_argument("--end", type=int, default=180, help="Simulation duration in seconds (default: 180).")
    parser.add_argument("--step-length", type=float, default=0.5, help="SUMO step length in seconds (default: 0.5).")
    parser.add_argument("--period", type=float, default=None, help="Optional override for car insertion period (seconds).")
    parser.add_argument("--seed", type=int, default=42, help="SUMO random seed (default: 42).")
    parser.add_argument("--grid-number", type=int, default=3, help="Grid intersections per side for --preset grid.")
    parser.add_argument("--grid-length", type=int, default=160, help="Block length in meters for --preset grid.")
    parser.add_argument("--lanes", type=int, default=2, help="Lanes per direction for --preset grid.")
    parser.add_argument("--warmup", type=float, default=15.0, help="Warm-up seconds excluded from KPIs.")
    parser.add_argument("--free-flow-speed", type=float, default=13.89, help="Free-flow reference speed in m/s (default: 13.89 = 50 km/h) for symmetric A/B KPIs.")
    parser.add_argument("--ab-compare", action="store_true", help="Export paired Baseline (fixed-time) and Intervention (actuated) bundles.")
    parser.add_argument("--allow-large", action="store_true", help="Bypass 25 km² bbox safety cap.")
    parser.add_argument("--keep-sumo-files", type=Path, default=None, help="Optional folder to save generated .net.xml, routes, and osm.sumocfg.")
    parser.add_argument("--gzip", action="store_true", help="Gzip-compress output .sumoviz bundle(s).")
    args = parser.parse_args()

    sumo_bin = shutil.which("sumo")
    if not sumo_bin:
        print("[error] Eclipse SUMO binary `sumo` not found on PATH.", file=sys.stderr)
        return 1
    if not CONVERTER.is_file():
        print(f"[error] Missing converter script: {CONVERTER}", file=sys.stderr)
        return 1

    bbox: tuple[float, float, float, float] | None = None
    vehicles = _parse_vehicles(args.vehicles)
    demand = args.demand
    end = args.end
    step_length = args.step_length
    seed = args.seed
    ab_compare = args.ab_compare
    name = args.name

    if args.recipe is not None:
        if args.recipe.stat().st_size > 1_048_576:
            raise ValueError("Recipe JSON exceeds 1 MiB safety cap.")
        data = json.loads(args.recipe.read_text(encoding="utf-8"))
        b = data.get("bbox")
        if not isinstance(b, dict):
            raise ValueError("Recipe JSON must contain a 'bbox' object.")
        bbox = (float(b["west"]), float(b["south"]), float(b["east"]), float(b["north"]))
        _parse_bbox(",".join(str(v) for v in bbox))
        name = name or str(data.get("name") or args.recipe.stem)
        end = max(30, min(7200, int(data.get("durationSec", end))))
        step_length = max(0.1, min(2.0, float(data.get("stepLengthSec", step_length))))
        demand = str(data.get("demand", demand))
        if demand not in DEMAND_PERIOD_BASE:
            demand = "medium"
        raw_veh = data.get("vehicles", vehicles)
        vehicles = _parse_vehicles(",".join(raw_veh) if isinstance(raw_veh, list) else str(raw_veh))
        ab_compare = bool(data.get("abCompare", ab_compare))
        seed = max(0, int(data.get("seed", seed)))
    elif args.bbox is not None:
        bbox = _parse_bbox(args.bbox)

    if bbox is not None:
        area = _bbox_area_km2(bbox)
        print(f"[sumo-lens] Selected OSM bbox area: {area:.2f} km²")
        if area > MAX_BBOX_AREA_KM2 and not args.allow_large:
            print(f"[error] bbox area {area:.2f} km² exceeds {MAX_BBOX_AREA_KM2:.0f} km² cap (pass --allow-large to override).", file=sys.stderr)
            return 2

    display_name = name or (
        "OSM Corridor Simulation" if bbox is not None
        else f"Real SUMO ({args.preset or (args.sumocfg.stem if args.sumocfg else args.net.stem)})"
    )
    slug = _slugify(display_name)
    base_out, intv_out = _resolve_ab_paths(args.output, ab_compare, slug)

    with tempfile.TemporaryDirectory(prefix="sumo_lens_") as tmp:
        work_dir = Path(tmp)
        fcd_base = work_dir / "fcd_baseline.xml"
        fcd_intv = work_dir / "fcd_intervention.xml"

        if args.sumocfg is not None:
            net_base = args.net_for_cfg
            _run_sumo_and_report(
                sumo_bin, net_base, [], None, fcd_base, end, step_length, seed, sumocfg=args.sumocfg
            )
            _convert_to_sumoviz(fcd_base, net_base, base_out, display_name, args.scenario_tag, args.warmup, args.gzip, args.free_flow_speed)
        else:
            osm_path: Path | None = None
            if bbox is not None:
                osm_path = _download_osm_bbox(bbox, work_dir / "area.osm.xml", work_dir)
                inc_peds = "pedestrian" in vehicles
                inc_rail = "rail" in vehicles
                net_base = _build_osm_network(osm_path, work_dir / "net_static.net.xml", "static", inc_peds, inc_rail)
                net_intv = _build_osm_network(osm_path, work_dir / "net_actuated.net.xml", "actuated", inc_peds, inc_rail) if ab_compare else None
            elif args.preset == "grid":
                net_base = _generate_grid_network(work_dir, args.grid_number, args.grid_length, args.lanes, "static")
                net_intv = _generate_grid_network(work_dir, args.grid_number, args.grid_length, args.lanes, "actuated") if ab_compare else None
            else:
                net_base = args.net.resolve()
                net_intv = None
                if ab_compare:
                    print("[warn] --ab-compare requires --bbox, --recipe, or --preset grid; exporting single run.", file=sys.stderr)
                    intv_out = None

            vtypes_path, route_files = _generate_multiclass_routes(
                work_dir, net_base, vehicles, demand, end, seed, period_override=args.period
            )

            col_base = _run_sumo_and_report(sumo_bin, net_base, route_files, None, fcd_base, end, step_length, seed)
            base_tag = f"Baseline · Fixed-Time ({col_base} col)" if ab_compare else args.scenario_tag
            _convert_to_sumoviz(fcd_base, net_base, base_out, display_name, base_tag, args.warmup, args.gzip, args.free_flow_speed, osm_path=osm_path)

            if net_intv is not None and intv_out is not None:
                col_intv = _run_sumo_and_report(
                    sumo_bin,
                    net_intv,
                    route_files,
                    None,
                    fcd_intv,
                    end,
                    step_length,
                    seed,
                    extra_args=["--tls.actuated.jam-threshold", "15"],
                )
                intv_tag = f"Intervention · Actuated ({col_intv} col)"
                _convert_to_sumoviz(fcd_intv, net_intv, intv_out, display_name, intv_tag, args.warmup, args.gzip, args.free_flow_speed, osm_path=osm_path)

            if args.keep_sumo_files is not None:
                args.keep_sumo_files.mkdir(parents=True, exist_ok=True)
                shutil.copy2(net_base, args.keep_sumo_files / "osm_baseline.net.xml")
                if net_intv is not None:
                    shutil.copy2(net_intv, args.keep_sumo_files / "osm_intervention.net.xml")
                shutil.copy2(vtypes_path, args.keep_sumo_files / "vtypes.add.xml")
                saved_routes = []
                for rf in route_files:
                    dst = args.keep_sumo_files / rf.name
                    shutil.copy2(rf, dst)
                    saved_routes.append(rf.name)
                _write_sumocfg(args.keep_sumo_files, "osm_baseline.net.xml", saved_routes, end, step_length)
                print(f"[sumo-lens] Saved editable SUMO files in {args.keep_sumo_files}")

    if intv_out is not None:
        print(f"[sumo-lens] Done! Drop both {base_out} and {intv_out} into SUMO Lens for paired A/B comparison.")
    else:
        print(f"[sumo-lens] Done! Drop {base_out} into SUMO Lens.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
