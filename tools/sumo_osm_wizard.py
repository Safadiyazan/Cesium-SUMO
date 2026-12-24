#!/usr/bin/env python3
"""
SUMO Lens — One-command Map / Scenario -> Real Eclipse SUMO -> .sumoviz Runner.

Wraps standard Eclipse SUMO CLI tools (netgenerate, randomTrips.py, sumo) and
tools/sumo_to_sumoviz.py so researchers and engineers can go from a grid preset,
a .net.xml(.gz) map, or an existing osmWebWizard.py .sumocfg straight to a
compact .sumoviz v1 bundle with zero collisions and zero server cost.

Examples:
  # 1. Offline 4x4 arterial grid (zero network needed)
  python3 tools/sumo_osm_wizard.py --preset grid -o public/samples/real-sumo-grid.sumoviz --gzip

  # 2. Existing osmWebWizard.py / research .sumocfg
  python3 tools/sumo_osm_wizard.py --sumocfg path/to/osm.sumocfg --net path/to/osm.net.xml.gz -o run.sumoviz --gzip

  # 3. Any .net.xml(.gz) network (auto-generates traffic demand via randomTrips.py)
  python3 tools/sumo_osm_wizard.py --net corridor.net.xml.gz -o corridor.sumoviz --end 300 --period 1.2 --gzip
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CONVERTER = REPO_ROOT / "tools" / "sumo_to_sumoviz.py"


def _find_sumo_tool(name: str) -> str | None:
    on_path = shutil.which(name)
    if on_path:
        return on_path
    sumo_home = os.environ.get("SUMO_HOME")
    candidates = [
        Path(sumo_home) / "tools" / name if sumo_home else None,
        Path("/usr/share/sumo/tools") / name,
        Path("/usr/local/share/sumo/tools") / name,
    ]
    for c in candidates:
        if c and c.is_file():
            return str(c)
    return None


def _run(cmd: list[str], cwd: Path | None = None) -> None:
    print(f"[sumo-lens] $ {' '.join(cmd)}")
    subprocess.run(cmd, cwd=str(cwd) if cwd else None, check=True)


def _generate_grid_network(work_dir: Path, grid_number: int, length: int, lanes: int) -> Path:
    netgenerate = shutil.which("netgenerate")
    if not netgenerate:
        raise RuntimeError("netgenerate not found on PATH. Install Eclipse SUMO (`apt install sumo` or `pip install eclipse-sumo`).")
    net_path = work_dir / "grid.net.xml"
    _run([
        netgenerate,
        "--grid",
        f"--grid.number={grid_number}",
        f"--grid.length={length}",
        f"--default.lanenumber={lanes}",
        "--default.speed=13.89",
        "--tls.guess=true",
        "--tls.default-type=actuated",
        "--no-turnarounds=true",
        "-o", str(net_path),
    ])
    return net_path


def _generate_routes(work_dir: Path, net_path: Path, end: int, period: float, seed: int) -> Path:
    random_trips = _find_sumo_tool("randomTrips.py")
    if not random_trips:
        raise RuntimeError("randomTrips.py not found. Install sumo-tools or set SUMO_HOME.")
    trips_path = work_dir / "trips.xml"
    rou_path = work_dir / "routes.rou.xml"
    _run([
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
    ], cwd=work_dir)
    return rou_path


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run Eclipse SUMO from a preset, .net.xml, or .sumocfg and export a .sumoviz v1 bundle."
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--preset", choices=["grid"], help="Generate a built-in synthetic arterial grid.")
    src.add_argument("--net", type=Path, help="Path to an existing SUMO .net.xml or .net.xml.gz network.")
    src.add_argument("--sumocfg", type=Path, help="Path to an existing .sumocfg (e.g. from osmWebWizard.py).")

    parser.add_argument("--net-for-cfg", type=Path, default=None, help="Explicit .net.xml(.gz) when using --sumocfg.")
    parser.add_argument("-o", "--output", type=Path, required=True, help="Output .sumoviz path.")
    parser.add_argument("--name", default=None, help="Scenario display name inside SUMO Lens.")
    parser.add_argument("--scenario-tag", default="Real SUMO Run", help="Scenario badge label.")
    parser.add_argument("--end", type=int, default=180, help="Simulation duration in seconds (default: 180).")
    parser.add_argument("--step-length", type=float, default=0.5, help="SUMO step length in seconds (default: 0.5).")
    parser.add_argument("--period", type=float, default=1.4, help="Vehicle insertion period in seconds (default: 1.4).")
    parser.add_argument("--seed", type=int, default=42, help="SUMO random seed (default: 42).")
    parser.add_argument("--grid-number", type=int, default=3, help="Grid intersections per side for --preset grid (default: 3).")
    parser.add_argument("--grid-length", type=int, default=160, help="Block length in meters for --preset grid (default: 160).")
    parser.add_argument("--lanes", type=int, default=2, help="Lanes per direction for --preset grid (default: 2).")
    parser.add_argument("--warmup", type=float, default=15.0, help="Warm-up seconds excluded from KPIs.")
    parser.add_argument("--gzip", action="store_true", help="Gzip-compress output .sumoviz bundle.")
    args = parser.parse_args()

    sumo_bin = shutil.which("sumo")
    if not sumo_bin:
        print("[error] Eclipse SUMO binary `sumo` not found on PATH.", file=sys.stderr)
        return 1
    if not CONVERTER.is_file():
        print(f"[error] Missing converter script: {CONVERTER}", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory(prefix="sumo_lens_") as tmp:
        work_dir = Path(tmp)
        fcd_path = work_dir / "fcd.xml"

        if args.sumocfg:
            net_path = args.net_for_cfg
            _run([
                sumo_bin,
                "-c", str(args.sumocfg.resolve()),
                "--end", str(args.end),
                "--step-length", str(args.step_length),
                "--seed", str(args.seed),
                "--fcd-output", str(fcd_path),
                "--collision.action", "warn",
                "--no-step-log", "true",
            ])
        else:
            if args.preset == "grid":
                net_path = _generate_grid_network(work_dir, args.grid_number, args.grid_length, args.lanes)
            else:
                net_path = args.net.resolve()
            rou_path = _generate_routes(work_dir, net_path, args.end, args.period, args.seed)
            _run([
                sumo_bin,
                "-n", str(net_path),
                "-r", str(rou_path),
                "--begin", "0",
                "--end", str(args.end),
                "--step-length", str(args.step_length),
                "--seed", str(args.seed),
                "--fcd-output", str(fcd_path),
                "--collision.action", "warn",
                "--no-step-log", "true",
            ])

        conv_cmd = [
            sys.executable,
            str(CONVERTER),
            "--fcd", str(fcd_path),
            "-o", str(args.output),
            "--name", args.name or f"Real SUMO ({args.preset or (args.sumocfg.stem if args.sumocfg else args.net.stem)})",
            "--scenario-tag", args.scenario_tag,
            "--warmup", str(args.warmup),
            "--seed-count", "1",
        ]
        if net_path and Path(net_path).is_file():
            conv_cmd.extend(["--net", str(net_path)])
        if args.gzip:
            conv_cmd.append("--gzip")
        _run(conv_cmd)

    print(f"[sumo-lens] Done! Drag & drop {args.output} straight into SUMO Lens.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
