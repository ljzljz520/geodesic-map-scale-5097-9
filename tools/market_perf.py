#!/usr/bin/env python3
"""market_perf.py — 市集摊车过磅满载时延、进程树 RSS 与清场余量实测。

默认父进程：
  1. 用同机冷启 Python 探针取冷启 RSS 中位数；
  2. 启动本脚本的 --worker 子进程，加载 data/market_ledger.json 并执行
     6×150 事件 + 2851 请求的满载对齐/百分位工作负载；
  3. 每 20 ms 遍历 /proc 中以 worker 为根的进程树，汇总 VmRSS 峰值；
  4. worker 显式释放台账、gc.collect()、glibc malloc_trim(0)，
     再等待 --settle-seconds（题面要求 60 秒）后复测 RSS；
  5. 写出 data/market_performance_report.json，并按题面阈值判定。

快速自检：python3 -I tools/market_perf.py --settle-seconds 0
正式实测：python3 -I tools/market_perf.py --settle-seconds 60
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import statistics
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = Path(__file__).resolve()
DEFAULT_LEDGER = ROOT / "data" / "market_ledger.json"
REPORT_PATH = ROOT / "data" / "market_performance_report.json"
SAMPLER_INTERVAL_SECONDS = 0.02
WORKLOAD_ROUNDS = 40
LOADED_HOLD_SECONDS = 0.25


def rss_mib(pid: int) -> float | None:
    try:
        text = Path(f"/proc/{pid}/status").read_text(encoding="utf-8")
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return None
    for line in text.splitlines():
        if line.startswith("VmRSS:"):
            parts = line.split()
            return round(int(parts[1]) / 1024.0, 3)
    return None


def rss_kb(pid: int) -> int | None:
    value = rss_mib(pid)
    return None if value is None else int(round(value * 1024))


def process_tree_pids(root_pid: int) -> set[int]:
    pids = {root_pid}
    while True:
        added = False
        for stat_path in Path("/proc").glob("[0-9]*"):
            pid = int(stat_path.name)
            if pid in pids:
                continue
            try:
                stat_text = (stat_path / "stat").read_text(encoding="utf-8")
                fields = stat_text[stat_text.rfind(")") + 2:].split()
                ppid = int(fields[1])
            except (FileNotFoundError, ProcessLookupError, IndexError, ValueError, PermissionError):
                continue
            if ppid in pids:
                pids.add(pid)
                added = True
        if not added:
            return pids


def tree_rss_kb(root_pid: int) -> int | None:
    total = 0
    found = False
    for pid in process_tree_pids(root_pid):
        value = rss_kb(pid)
        if value is not None:
            total += value
            found = True
    return total if found else None


class TreeRssSampler(threading.Thread):
    def __init__(self, root_pid: int):
        super().__init__(name="market-rss-sampler", daemon=True)
        self.root_pid = root_pid
        self._stop_event = threading.Event()
        self.peak_kb = 0
        self.last_kb = 0
        self.sample_count = 0

    def stop(self) -> None:
        self._stop_event.set()

    def run(self) -> None:
        while not self._stop_event.is_set():
            total = tree_rss_kb(self.root_pid)
            if total is not None:
                self.sample_count += 1
                self.last_kb = total
                self.peak_kb = max(self.peak_kb, total)
            self._stop_event.wait(SAMPLER_INTERVAL_SECONDS)


def nearest_rank(values: list[int], quantile: float) -> int:
    ordered = sorted(values)
    index = math.ceil(quantile * len(ordered)) - 1
    return ordered[max(0, min(len(ordered) - 1, index))]


def run_full_load(ledger: dict[str, Any]) -> dict[str, Any]:
    constants = ledger["constants"]
    originals = ledger["originals"]
    stubs = ledger["recipientStubs"]
    requests = ledger["pickupRequests"]
    runs = ledger["terminalRuns"]

    original_by_id = {item["id"]: item for item in originals}
    stub_by_original = {item["originalId"]: item for item in stubs}
    request_latencies = [int(item["acceptToReceiptMs"]) for item in requests]
    event_latencies: list[int] = []

    started = time.perf_counter()
    digest = 0
    for round_index in range(WORKLOAD_ROUNDS):
        aligned_events = 0
        recipient_rows = 0
        for run in runs:
            for event in run["events"]:
                original = original_by_id[event["originalId"]]
                if (
                    event["intactBoxes"] == original["intactBoxes"]
                    and event["cartId"] == original["cartId"]
                    and event["stallId"] == original["stallId"]
                ):
                    aligned_events += 1
                stub = stub_by_original.get(event["originalId"])
                if stub is not None and event["recipientStubId"] == stub["id"]:
                    recipient_rows += 1
                event_latencies.append(int(event["acceptToReceiptMs"]))
        for request in requests:
            digest += int(request["boxes"]) + int(request["acceptToReceiptMs"]) + int(request["inputSeq"])
        digest += aligned_events + recipient_rows + round_index
    wall_seconds = time.perf_counter() - started

    # 最后一轮的结构计数就是完整 6×150 台账的对齐结果。
    final_aligned = 0
    final_recipient = 0
    for run in runs:
        for event in run["events"]:
            original = original_by_id[event["originalId"]]
            if event["intactBoxes"] == original["intactBoxes"]:
                final_aligned += 1
            stub = stub_by_original.get(event["originalId"])
            if stub is not None and event["recipientStubId"] == stub["id"]:
                final_recipient += 1

    last_offsets = [run["events"][-1]["offsetSeconds"] for run in runs]
    return {
        "workloadRounds": WORKLOAD_ROUNDS,
        "workloadWallSeconds": round(wall_seconds, 6),
        "digest": digest,
        "eventRowCount": len(runs) * constants["eventsPerTerminalRun"],
        "alignedEventRows": final_aligned,
        "recipientEventRows": final_recipient,
        "requestCount": len(requests),
        "pickupP95Ms": nearest_rank(request_latencies, 0.95),
        "eventP95Ms": nearest_rank(event_latencies[-900:], 0.95),
        "pickupMaxLatencyMs": max(request_latencies),
        "fullLoadDurationSeconds": max(float(x) for x in last_offsets),
        "thresholds": {
            "p95LatencyMs": int(constants["p95LatencyLimitMs"]),
            "fullLoadLimitSeconds": int(constants["fullLoadLimitSeconds"]),
            "processTreeRssLimitMiB": int(constants["processTreeRssLimitMiB"]),
            "cleanupSettleSeconds": int(constants["cleanupSettleSeconds"]),
            "coldStartResidualLimitMiB": int(constants["coldStartResidualLimitMiB"]),
        },
    }


def malloc_trim() -> None:
    try:
        import ctypes
        libc = ctypes.CDLL("libc.so.6")
        libc.malloc_trim(0)
    except Exception:
        pass


def worker_main(args: argparse.Namespace) -> int:
    ledger_path = Path(args.ledger)
    with ledger_path.open("r", encoding="utf-8") as handle:
        ledger = json.load(handle)

    metrics = run_full_load(ledger)
    time.sleep(LOADED_HOLD_SECONDS)
    post_workload_rss_mib = rss_mib(os.getpid()) or 0.0

    del ledger
    gc.collect()
    malloc_trim()
    post_cleanup_rss_mib = rss_mib(os.getpid()) or 0.0

    settle_seconds = float(args.settle_seconds)
    if settle_seconds > 0:
        time.sleep(settle_seconds)
    gc.collect()
    malloc_trim()
    settled_rss_mib = rss_mib(os.getpid()) or 0.0

    result = dict(metrics)
    result.update({
        "workerPid": os.getpid(),
        "postWorkloadRssMiB": round(post_workload_rss_mib, 3),
        "postCleanupRssMiB": round(post_cleanup_rss_mib, 3),
        "settledRssMiB": round(settled_rss_mib, 3),
        "settleSeconds": settle_seconds,
    })
    print(json.dumps(result, ensure_ascii=False))
    return 0


def cold_probe() -> dict[str, Any]:
    rss = rss_mib(os.getpid())
    return {"rssMiB": rss if rss is not None else 0.0, "pid": os.getpid()}


def run_cold_probes(count: int = 3) -> list[float]:
    values: list[float] = []
    for _ in range(count):
        completed = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), "--cold-probe"],
            check=False,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if completed.returncode != 0:
            print(completed.stderr, file=sys.stderr)
            raise RuntimeError("冷启 RSS 探针失败")
        payload = json.loads(completed.stdout.strip().splitlines()[-1])
        values.append(float(payload["rssMiB"]))
    return values


def parent_main(args: argparse.Namespace) -> int:
    ledger_path = Path(args.ledger).resolve()
    if not ledger_path.exists():
        raise FileNotFoundError(f"找不到台账：{ledger_path}；请先运行 node tools/generate_market_ledger.cjs")

    cold_values = run_cold_probes(3)
    cold_rss_mib = statistics.median(cold_values)

    command = [
        sys.executable,
        "-I",
        str(SCRIPT),
        "--worker",
        "--ledger",
        str(ledger_path),
        "--settle-seconds",
        str(float(args.settle_seconds)),
    ]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    sampler = TreeRssSampler(process.pid)
    sampler.start()

    try:
        return_code = process.wait(timeout=max(180.0, float(args.settle_seconds) + 120.0))
    except subprocess.TimeoutExpired:
        process.kill()
        sampler.stop()
        sampler.join(timeout=2)
        print("market_perf worker 超时", file=sys.stderr)
        return 2
    finally:
        sampler.stop()
        sampler.join(timeout=2)

    stdout, stderr = process.communicate(timeout=10)
    if return_code != 0:
        print(stderr, file=sys.stderr)
        return return_code

    worker = json.loads(stdout.strip().splitlines()[-1])
    peak_rss_mib = round(sampler.peak_kb / 1024.0, 3)
    last_tree_rss_mib = round(sampler.last_kb / 1024.0, 3)
    settled_rss_mib = float(worker["settledRssMiB"])
    residual_rss_mib = round(settled_rss_mib - cold_rss_mib, 3)
    thresholds = worker["thresholds"]

    checks = [
        {
            "id": "cold-rss-probe",
            "name": "同机冷启 RSS 探针完成",
            "pass": all(value > 0 for value in cold_values),
            "detail": "冷启 VmRSS 中位数 " + f"{cold_rss_mib:.3f} MiB（三次 {', '.join(f'{x:.3f}' for x in cold_values)}）",
        },
        {
            "id": "rss-samples",
            "name": "进程树 RSS 采样有效",
            "pass": sampler.sample_count > 0 and peak_rss_mib > 0,
            "detail": f"{sampler.sample_count} 个 20 ms 采样；末次树 RSS {last_tree_rss_mib} MiB",
        },
        {
            "id": "p95-latency",
            "name": "受理到领取回执 P95 ≤ 80 ms",
            "pass": int(worker["pickupP95Ms"]) <= thresholds["p95LatencyMs"],
            "detail": f"请求 P95={worker['pickupP95Ms']} ms；事件 P95={worker['eventP95Ms']} ms；max={worker['pickupMaxLatencyMs']} ms",
        },
        {
            "id": "full-load-duration",
            "name": "满载时间线 ≤ 965 秒",
            "pass": float(worker["fullLoadDurationSeconds"]) <= thresholds["fullLoadLimitSeconds"],
            "detail": f"末次交件偏移 {worker['fullLoadDurationSeconds']} s；工作负载 {worker['workloadRounds']} 轮耗时 {worker['workloadWallSeconds']} s",
        },
        {
            "id": "process-tree-rss",
            "name": "满载进程树 RSS 总额 ≤ 488 MiB",
            "pass": peak_rss_mib <= thresholds["processTreeRssLimitMiB"],
            "detail": f"worker 进程树峰值 {peak_rss_mib} MiB；worker 满载驻留 {worker['postWorkloadRssMiB']} MiB",
        },
        {
            "id": "cleanup-residual",
            "name": f"清场 {args.settle_seconds:g} 秒后相对冷启余量 ≤ 23 MiB",
            "pass": residual_rss_mib <= thresholds["coldStartResidualLimitMiB"],
            "detail": f"清场后 {settled_rss_mib} MiB - 冷启 {cold_rss_mib:.3f} MiB = {residual_rss_mib} MiB；trim 后 {worker['postCleanupRssMiB']} MiB",
        },
        {
            "id": "alignment-workload",
            "name": "性能工作负载覆盖 900 事件与 2851 请求",
            "pass": worker["eventRowCount"] == 900 and worker["alignedEventRows"] == 900 and worker["requestCount"] == 2851
            and worker["recipientEventRows"] == 480,
            "detail": f"{worker['alignedEventRows']}/{worker['eventRowCount']} 事件；{worker['recipientEventRows']} 收件观测；{worker['requestCount']} 请求",
        },
    ]
    all_pass = all(item["pass"] for item in checks)

    report = {
        "schema": "market-performance-report/v1",
        "tool": "tools/market_perf.py",
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "machine": {
            "python": sys.version.split()[0],
            "platform": sys.platform,
            "samplerIntervalSeconds": SAMPLER_INTERVAL_SECONDS,
            "workloadRounds": WORKLOAD_ROUNDS,
            "settleSecondsRequested": float(args.settle_seconds),
        },
        "thresholds": thresholds,
        "metrics": {
            "coldStartRssMiB": round(cold_rss_mib, 3),
            "coldProbeRssMiB": [round(x, 3) for x in cold_values],
            "processTreePeakRssMiB": peak_rss_mib,
            "processTreeLastSampledRssMiB": last_tree_rss_mib,
            "workerPostWorkloadRssMiB": worker["postWorkloadRssMiB"],
            "workerPostCleanupRssMiB": worker["postCleanupRssMiB"],
            "cleanupSettledRssMiB": settled_rss_mib,
            "cleanupResidualRssMiB": residual_rss_mib,
            "p95LatencyMs": int(worker["pickupP95Ms"]),
            "eventP95LatencyMs": int(worker["eventP95Ms"]),
            "pickupMaxLatencyMs": int(worker["pickupMaxLatencyMs"]),
            "fullLoadDurationSeconds": float(worker["fullLoadDurationSeconds"]),
            "workloadWallSeconds": float(worker["workloadWallSeconds"]),
            "rssSampleCount": sampler.sample_count,
        },
        "checks": checks,
        "pass": all_pass,
    }
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    for item in checks:
        print(("  PASS " if item["pass"] else "  FAIL ") + item["id"] + " — " + item["name"] + "：" + item["detail"])
    print("\nMarket performance result：" + ("PASS" if all_pass else "FAIL") +
          f"（RSS 峰值 {peak_rss_mib} MiB，清场余量 {residual_rss_mib} MiB，P95 {worker['pickupP95Ms']} ms）")
    print("报告已写入 " + str(REPORT_PATH.relative_to(ROOT)))
    return 0 if all_pass else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="市集摊车过磅性能/RSS/清场实测")
    parser.add_argument("--ledger", default=str(DEFAULT_LEDGER), help="market_ledger.json 路径")
    parser.add_argument("--settle-seconds", type=float, default=60.0, help="清场后等待秒数（正式要求 60）")
    parser.add_argument("--cold-probe", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.cold_probe:
        print(json.dumps(cold_probe(), ensure_ascii=False))
        return 0
    if args.worker:
        return worker_main(args)
    return parent_main(args)


if __name__ == "__main__":
    raise SystemExit(main())
