#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
verify_distances.py — 标尺端点地距的独立复算工具（不引用任何 JS 代码）

复算内容：
  1. 用 Python 独立实现 WGS84 Vincenty 反算与三种投影（EQC / Web Mercator / LCC）；
  2. 按 data/map_data.json 中 canonical 场景的参数，完整回放
     “初始适配海岸全幅 → 拖选绘制区域 → 成图适配 → 标尺端点反算 → 端点地距”；
  3. 与 data/app_measurements.json（图形程序同一几何内核产出的实测快照）逐项对照；
  4. 独立累加三条未显露实走轨迹长度、复算刻尺读数，并核对“被误导的返程”结论；
  5. 校验切换投影确实改变同一刻尺像素长度对应的地面距离。

用法：
  python3 -I tools/verify_distances.py            # 从仓库根目录或任意目录运行均可
  python3 -I tools/verify_distances.py --json-out data/verification_report.json
退出码 0 全部通过，1 存在不一致。
"""
import argparse
import json
import math
import os
import sys
from datetime import datetime, timezone

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(REPO_ROOT, "data")

WGS84_A = 6378137.0
WGS84_F = 1 / 298.257223563
WGS84_B = WGS84_A * (1 - WGS84_F)
R_SPHERE = 6371000.0
TOL_COORD_DEG = 2e-6      # 端点经纬度一致容差（约 0.2 m）
TOL_DIST_M = 0.5          # 端点地距一致容差（Vincenty 双实现应远小于此）
TOL_TRACK_REL = 1e-6


# ---------------- 独立大地测量 ----------------

def vincenty_m(a, b):
    """WGS84 Vincenty 逆解，返回距离（米）。a/b = (lon_deg, lat_deg)。"""
    lon1, lat1 = a
    lon2, lat2 = b
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    L = math.radians(lon2 - lon1)
    U1 = math.atan((1 - WGS84_F) * math.tan(phi1))
    U2 = math.atan((1 - WGS84_F) * math.tan(phi2))
    sinU1, cosU1 = math.sin(U1), math.cos(U1)
    sinU2, cosU2 = math.sin(U2), math.cos(U2)

    lam = L
    for _ in range(300):
        sin_lam, cos_lam = math.sin(lam), math.cos(lam)
        sin_sigma = math.sqrt(
            (cosU2 * sin_lam) ** 2 +
            (cosU1 * sinU2 - sinU1 * cosU2 * cos_lam) ** 2
        )
        if sin_sigma == 0:
            return 0.0
        cos_sigma = sinU1 * sinU2 + cosU1 * cosU2 * cos_lam
        sigma = math.atan2(sin_sigma, cos_sigma)
        sin_alpha = cosU1 * cosU2 * sin_lam / sin_sigma
        cos_sq_alpha = 1 - sin_alpha ** 2
        if cos_sq_alpha == 0:
            cos2_sigma_m = 0.0
        else:
            cos2_sigma_m = cos_sigma - 2 * sinU1 * sinU2 / cos_sq_alpha
        C = WGS84_F / 16 * cos_sq_alpha * (4 + WGS84_F * (4 - 3 * cos_sq_alpha))
        lam_prev = lam
        lam = L + (1 - C) * WGS84_F * sin_alpha * (
            sigma + C * sin_sigma * (
                cos2_sigma_m + C * cos_sigma * (-1 + 2 * cos2_sigma_m ** 2)
            )
        )
        if abs(lam - lam_prev) < 1e-12:
            break

    u_sq = cos_sq_alpha * (WGS84_A ** 2 - WGS84_B ** 2) / WGS84_B ** 2
    A = 1 + u_sq / 16384 * (4096 + u_sq * (-768 + u_sq * (320 - 175 * u_sq)))
    B = u_sq / 1024 * (256 + u_sq * (-128 + u_sq * (74 - 47 * u_sq)))
    delta_sigma = B * sin_sigma * (
        cos2_sigma_m + B / 4 * (
            cos_sigma * (-1 + 2 * cos2_sigma_m ** 2) -
            B / 6 * cos2_sigma_m * (-3 + 4 * sin_sigma ** 2) *
            (-3 + 4 * cos2_sigma_m ** 2)
        )
    )
    return WGS84_B * A * (sigma - delta_sigma)


def polyline_length_m(points):
    return sum(vincenty_m(points[i - 1], points[i]) for i in range(1, len(points)))


# ---------------- 独立投影实现（正/反算，单位米） ----------------

class Eqc:
    pid = "eqc"

    def forward(self, lon, lat):
        return R_SPHERE * math.radians(lon), R_SPHERE * math.radians(lat)

    def inverse(self, x, y):
        return math.degrees(x / R_SPHERE), math.degrees(y / R_SPHERE)


class Mercator:
    pid = "mercator"

    def forward(self, lon, lat):
        phi = math.radians(max(-85.0, min(85.0, lat)))
        y = R_SPHERE * math.log(math.tan(math.pi / 4 + phi / 2))
        return R_SPHERE * math.radians(lon), y

    def inverse(self, x, y):
        lat = math.degrees(2 * math.atan(math.exp(y / R_SPHERE)) - math.pi / 2)
        return math.degrees(x / R_SPHERE), lat


class Lcc:
    """兰伯特等角圆锥，双标准纬线 26°N/42°N，中央经线 120.5°E，与 JS 定义一致。"""
    pid = "lcc"

    def __init__(self, phi1=26.0, phi2=42.0, phi0=34.0, lam0=120.5):
        self.p1 = math.radians(phi1)
        self.p2 = math.radians(phi2)
        self.p0 = math.radians(phi0)
        self.l0 = math.radians(lam0)
        t1 = math.tan(math.pi / 4 + self.p1 / 2)
        t2 = math.tan(math.pi / 4 + self.p2 / 2)
        self.n = math.log(math.cos(self.p1) / math.cos(self.p2)) / math.log(t2 / t1)
        self.F = math.cos(self.p1) * t1 ** self.n / self.n
        self.rho0 = R_SPHERE * self.F / math.tan(math.pi / 4 + self.p0 / 2) ** self.n

    def _rho(self, phi):
        return R_SPHERE * self.F / math.tan(math.pi / 4 + phi / 2) ** self.n

    def forward(self, lon, lat):
        phi, lam = math.radians(lat), math.radians(lon)
        rho = self._rho(phi)
        theta = self.n * (lam - self.l0)
        return rho * math.sin(theta), self.rho0 - rho * math.cos(theta)

    def inverse(self, x, y):
        yp = self.rho0 - y
        rho = math.hypot(x, yp)
        theta = math.atan2(x, yp)
        t = (R_SPHERE * self.F / rho) ** (1 / self.n)
        phi = 2 * math.atan(t) - math.pi / 2
        lam = self.l0 + theta / self.n
        return math.degrees(lam), math.degrees(phi)


PROJECTIONS = {"eqc": Eqc(), "mercator": Mercator(), "lcc": Lcc()}


def projected_bounds(proj, bounds):
    pts = [
        (bounds["lonMin"], bounds["latMin"]), (bounds["lonMax"], bounds["latMin"]),
        (bounds["lonMax"], bounds["latMax"]), (bounds["lonMin"], bounds["latMax"]),
        ((bounds["lonMin"] + bounds["lonMax"]) / 2, bounds["latMin"]),
        ((bounds["lonMin"] + bounds["lonMax"]) / 2, bounds["latMax"]),
        (bounds["lonMin"], (bounds["latMin"] + bounds["latMax"]) / 2),
        (bounds["lonMax"], (bounds["latMin"] + bounds["latMax"]) / 2),
    ]
    xs, ys = [], []
    for lon, lat in pts:
        x, y = proj.forward(lon, lat)
        xs.append(x)
        ys.append(y)
    return min(xs), max(xs), min(ys), max(ys)


# ---------------- 与 geometry.js 相同的变换约定（此处为独立重写） ----------------

def fit_transform(pid, bounds, width, height, padding):
    proj = PROJECTIONS[pid]
    xmin, xmax, ymin, ymax = projected_bounds(proj, bounds)
    avail_w = max(10, width - 2 * padding)
    avail_h = max(10, height - 2 * padding)
    k = min(avail_w / max(1.0, xmax - xmin), avail_h / max(1.0, ymax - ymin))
    xc, yc = (xmin + xmax) / 2, (ymin + ymax) / 2
    return {"projection": pid, "k": k, "a": width / 2 - k * xc, "b": height / 2 + k * yc}


def screen_to_geo(t, sx, sy):
    x = (sx - t["a"]) / t["k"]
    y = (t["b"] - sy) / t["k"]
    return PROJECTIONS[t["projection"]].inverse(x, y)


def measure_ruler(t, r):
    g1 = screen_to_geo(t, r["x1"], r["y1"])
    g2 = screen_to_geo(t, r["x2"], r["y2"])
    return {
        "endpoint1": {"lon": g1[0], "lat": g1[1]},
        "endpoint2": {"lon": g2[0], "lat": g2[1]},
        "groundDistanceM": vincenty_m(g1, g2),
        "screenLengthPx": math.hypot(r["x2"] - r["x1"], r["y2"] - r["y1"]),
    }


def selection_region_from_drag(t0, drag):
    corners = [
        (drag["x"], drag["y"]),
        (drag["x"] + drag["width"], drag["y"]),
        (drag["x"] + drag["width"], drag["y"] + drag["height"]),
        (drag["x"], drag["y"] + drag["height"]),
    ]
    geos = [screen_to_geo(t0, x, y) for x, y in corners]
    return {
        "lonMin": min(g[0] for g in geos),
        "lonMax": max(g[0] for g in geos),
        "latMin": min(g[1] for g in geos),
        "latMax": max(g[1] for g in geos),
    }


def nearest_tick_reading(chord_km, tick_km):
    return math.floor(chord_km / tick_km + 0.5) * tick_km


# ---------------- 主核对流程 ----------------

class Report:
    def __init__(self):
        self.checks = []
        self.passed = 0
        self.failed = 0

    def add(self, cid, name, ok, detail):
        self.checks.append({"id": cid, "name": name, "pass": bool(ok), "detail": detail})
        if ok:
            self.passed += 1
        else:
            self.failed += 1
        flag = "PASS" if ok else "FAIL"
        print(f"[{flag}] {cid} {name} — {detail}")


def load_json(name):
    with open(os.path.join(DATA_DIR, name), "r", encoding="utf-8") as fh:
        return json.load(fh)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json-out", default=os.path.join(DATA_DIR, "verification_report.json"))
    args = ap.parse_args()

    print("=" * 72)
    print("标尺端点地距 · 独立复算（Python Vincenty + 独立投影实现）")
    print("仓库:", REPO_ROOT)
    print("时间(UTC):", datetime.now(timezone.utc).isoformat(timespec="seconds"))
    print("=" * 72)

    D = load_json("map_data.json")
    S = load_json("app_measurements.json")
    rep = Report()

    C = D["canonical"]
    W, H, P0 = C["canvas"]["width"], C["canvas"]["height"], C["canvas"]["padding"]
    extent_name = C["initialFit"]["extent"]
    coast_extent = D[extent_name]

    # 1) 回放初始适配与拖选区域
    t0 = fit_transform(C["initialFit"]["projection"], coast_extent, W, H, P0)
    region = selection_region_from_drag(t0, C["selectionDrag"])
    snap_region = S["canonicalSelection"]
    region_ok = all(abs(region[k] - snap_region[k]) < 1e-9 for k in region)
    rep.add(
        "region-replay", "拖选绘制区域回放（跨纬度海岸带）",
        region_ok,
        f"复算区域 lon[{region['lonMin']:.4f},{region['lonMax']:.4f}] "
        f"lat[{region['latMin']:.4f},{region['latMax']:.4f}]，"
        f"纬度跨度 {region['latMax'] - region['latMin']:.2f}°；"
        f"快照 lon[{snap_region['lonMin']:.4f},{snap_region['lonMax']:.4f}] "
        f"lat[{snap_region['latMin']:.4f},{snap_region['latMax']:.4f}]"
    )

    # 2) 画布三投影场景逐项对照
    snap_by_id = {s["id"]: s for s in S["canonicalScenarios"]}
    proj_distances = {}
    for pid in C["canvasProjections"]:
        tid = f"canvas_{pid}"
        t = fit_transform(pid, region, W, H, C["finalFit"]["padding"])
        mine = measure_ruler(t, C["ruler"])
        snap = snap_by_id[tid]
        d_diff = abs(mine["groundDistanceM"] - snap["groundDistanceM"])
        c1 = max(abs(mine["endpoint1"]["lon"] - snap["endpoint1"]["lon"]),
                 abs(mine["endpoint1"]["lat"] - snap["endpoint1"]["lat"]))
        c2 = max(abs(mine["endpoint2"]["lon"] - snap["endpoint2"]["lon"]),
                 abs(mine["endpoint2"]["lat"] - snap["endpoint2"]["lat"]))
        ok = d_diff < TOL_DIST_M and c1 < TOL_COORD_DEG and c2 < TOL_COORD_DEG
        proj_distances[pid] = mine["groundDistanceM"]
        rep.add(
            tid + "-distance", f"画布场景 {pid} 标尺端点地距独立复算",
            ok,
            f"Python={mine['groundDistanceM'] / 1000:.4f} km  "
            f"程序快照={snap['groundDistanceM'] / 1000:.4f} km  "
            f"差={d_diff:.4f} m；端点坐标最大差={max(c1, c2):.2e}°"
        )

    # 3) 投影切换确实改变同一刻尺的地面长度
    d_mer, d_eqc, d_lcc = (proj_distances["mercator"], proj_distances["eqc"], proj_distances["lcc"])
    switch_ok = max(abs(d_mer - d_eqc), abs(d_mer - d_lcc), abs(d_eqc - d_lcc)) > 1000.0
    rep.add(
        "projection-switch", "切换投影改变各段地面长度（同一 180/176px 刻尺）",
        switch_ok,
        f"Mercator={d_mer / 1000:.2f} km，EQC={d_eqc / 1000:.2f} km，LCC={d_lcc / 1000:.2f} km；"
        f"最大极差 {max(abs(d_mer-d_eqc), abs(d_mer-d_lcc), abs(d_eqc-d_lcc)) / 1000:.2f} km"
    )

    # 4) 图幅常规/挤压两状态
    sheet_py_distances = {}
    sheet_lat = {}
    for key, st in C["sheet"]["states"].items():
        sid = f"sheet_{key}"
        fr = st["frame"]
        local_t = fit_transform(C["sheet"]["projection"], region, fr["w"], fr["h"], C["sheet"]["padding"])
        t_sheet = {"projection": local_t["projection"], "k": local_t["k"],
                   "a": fr["x"] + local_t["a"], "b": fr["y"] + local_t["b"]}
        ruler = {"x1": st["bar"]["x"], "y1": st["bar"]["y"],
                 "x2": st["bar"]["x"] + st["bar"]["len"], "y2": st["bar"]["y"]}
        mine = measure_ruler(t_sheet, ruler)
        sheet_py_distances[key] = mine["groundDistanceM"] / 1000
        sheet_lat[key] = (mine["endpoint1"]["lat"] + mine["endpoint2"]["lat"]) / 2
        snap = snap_by_id[sid]
        d_diff = abs(mine["groundDistanceM"] - snap["groundDistanceM"])
        c1 = max(abs(mine["endpoint1"]["lon"] - snap["endpoint1"]["lon"]),
                 abs(mine["endpoint1"]["lat"] - snap["endpoint1"]["lat"]))
        c2 = max(abs(mine["endpoint2"]["lon"] - snap["endpoint2"]["lon"]),
                 abs(mine["endpoint2"]["lat"] - snap["endpoint2"]["lat"]))
        ok = d_diff < TOL_DIST_M and c1 < TOL_COORD_DEG and c2 < TOL_COORD_DEG
        rep.add(
            sid + "-distance", f"图幅场景「{st['label']}」标尺端点地距复算",
            ok,
            f"Python={mine['groundDistanceM'] / 1000:.4f} km  "
            f"快照={snap['groundDistanceM'] / 1000:.4f} km  差={d_diff:.4f} m；"
            f"标尺中点纬度={((mine['endpoint1']['lat'] + mine['endpoint2']['lat']) / 2):.2f}°"
        )

    # 挤压把标尺移到更高纬度、畸变更大位置：两状态中点纬度应显著北移
    n_snap = snap_by_id["sheet_normal"]
    q_snap = snap_by_id["sheet_squeezed"]
    lat_n = (n_snap["endpoint1"]["lat"] + n_snap["endpoint2"]["lat"]) / 2
    lat_q = (q_snap["endpoint1"]["lat"] + q_snap["endpoint2"]["lat"]) / 2
    squeeze_ok = lat_q - lat_n > 10 and q_snap["scaleFactor"]["k"] > n_snap["scaleFactor"]["k"] * 1.15
    rep.add(
        "sheet-squeeze-distortion", "版心挤压使标尺移向畸变更大位置",
        squeeze_ok,
        f"常规中点 {lat_n:.2f}°N（墨卡托比例系数 {n_snap['scaleFactor']['k']:.3f}）→ "
        f"挤压后 {lat_q:.2f}°N（系数 {q_snap['scaleFactor']['k']:.3f}）"
    )

    # 5) 独立复算未显露实走轨迹与刻尺读数
    issued = {g["id"]: g["issued"] for g in D["groups"]}
    snap_rows = {r["trackId"]: r for r in S["trackVerification"]["rows"]}
    track_results = []
    for tr in D["hiddenTracks"]:
        actual = polyline_length_m(tr["points"])
        chord = vincenty_m(tr["points"][0], tr["points"][-1])
        spec = issued[tr["groupId"]]
        reading = nearest_tick_reading(chord / 1000.0, spec["tickKm"])
        under = actual / 1000.0 - reading
        sr = snap_rows[tr["id"]]
        ok_len = abs(actual / 1000 - sr["actualKm"]) < TOL_TRACK_REL * sr["actualKm"] + 0.01
        ok_chord = abs(chord / 1000 - sr["chordKm"]) < 1e-3
        ok_read = abs(reading - sr["readingKm"]) < 1e-9
        rep.add(
            tr["id"] + "-track", f"实走轨迹长度/读数复算：{tr['groupId']}",
            ok_len and ok_chord and ok_read,
            f"独立轨迹长={actual / 1000:.3f} km（快照 {sr['actualKm']:.3f}），"
            f"直线端点={chord / 1000:.3f} km，刻尺读数={reading:.2f} km，"
            f"少估={under:.2f} km"
        )
        track_results.append({"trackId": tr["id"], "groupId": tr["groupId"],
                              "actualKm": actual / 1000, "chordKm": chord / 1000,
                              "readingKm": reading, "underestimateKm": under})

    misled = max(track_results, key=lambda r: r["underestimateKm"])
    verdict_ok = (
        misled["trackId"] == S["trackVerification"]["verdict"]["misledTrackId"]
        and misled["groupId"] == "hiker"
        and misled["underestimateKm"] > 5.0
    )
    rep.add(
        "misled-verdict", "核验“哪趟返程被误导”的结论",
        verdict_ok,
        f"独立复算最大少估行程为 {misled['groupId']}（{misled['trackId']}）"
        f"：实走 {misled['actualKm']:.2f} km vs 刻尺读数 {misled['readingKm']:.2f} km，"
        f"少估 {misled['underestimateKm']:.2f} km；程序结论="
        f"{S['trackVerification']['verdict']['misledGroupName']}"
    )

    # 6) 刻线预算一致性
    alloc_rows = S["allocationDefault"]["rows"]
    used = sum(r["ticks"] for r in alloc_rows)
    budget_ok = used <= D["tickBudget"] and used == S["allocationDefault"]["usedTicks"]
    rep.add("tick-budget", "当日有限刻线预算分配一致", budget_ok,
            f"已分配 {used}/{D['tickBudget']} 格；" +
            "；".join(f"{r['groupName']} {r['ticks']}×{r['tickKm']}km" for r in alloc_rows))

    report = {
        "tool": "tools/verify_distances.py",
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "tolerances": {"coordDeg": TOL_COORD_DEG, "distanceM": TOL_DIST_M},
        "summary": {"passed": rep.passed, "failed": rep.failed, "allPass": rep.failed == 0},
        "independentRecompute": {
            "region": region,
            "canvasDistancesKm": {k: v / 1000 for k, v in proj_distances.items()},
            "sheetDistancesKm": sheet_py_distances,
            "sheetMidpointLat": sheet_lat,
            "tracks": track_results,
            "misledTrackId": misled["trackId"]
        },
        "checks": rep.checks,
    }
    with open(args.json_out, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    print("-" * 72)
    print(f"结果：{rep.passed} 项通过，{rep.failed} 项失败；报告已写入 {args.json_out}")
    return 0 if rep.failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
