#!/usr/bin/env python3
"""verify_market.py — 市集摊车过磅台账的独立 Python 核对器。

不加载 assets/market.js，也不调用 Node；只读取
data/market_ledger.json（由 tools/generate_market_ledger.cjs 生成），
用 Python 标准库独立复核题面中的全部数量、时序、签验和逐事件对齐不变量，
并写出 data/market_verification_report.json。

用法：
    python3 -I tools/verify_market.py
    python3 -I tools/verify_market.py /path/to/market_ledger.json
"""

from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_LEDGER = ROOT / "data" / "market_ledger.json"
REPORT_PATH = ROOT / "data" / "market_verification_report.json"

EXPECTED_ACCEPTANCE = {
    "originalStubCount": 623,
    "recipientStubCount": 80,
    "receiptClockDeltaMs": 1246,
    "crossSeatRetryCount": 46,
    "sameNameNewOrderPairs": 31,
    "receivingSeatCount": 9,
    "predecessorSignedDocumentCount": 60,
    "formalRevisionCount": 90,
    "missedPaymentCount": 0,
    "fieldReviewRounds": 3,
    "inputRatePerSecond": 39,
    "pickupRequestCount": 2851,
    "verificationChecks": 3,
    "pickupEndpointCount": 6,
    "fullLoadLimitSeconds": 965,
    "p95LatencyLimitMs": 80,
    "processTreeRssLimitMiB": 488,
    "cleanupSettleSeconds": 60,
    "coldStartResidualLimitMiB": 23,
    "terminalRunCount": 6,
    "eventsPerTerminalRun": 150,
    "photocopyOriginalMm": 300,
    "photocopyCopiedMm": 284.4,
}


def nearest_rank(values: list[int], quantile: float) -> int:
    ordered = sorted(values)
    index = math.ceil(quantile * len(ordered)) - 1
    return ordered[max(0, min(len(ordered) - 1, index))]


def linear_percentile(values: list[float], quantile: float) -> float:
    ordered = sorted(values)
    pos = (len(ordered) - 1) * quantile
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return float(ordered[lo])
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)


def load_ledger(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def verify(ledger: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    checks: list[dict[str, Any]] = []

    def check(cid: str, name: str, ok: bool, detail: Any) -> bool:
        item = {"id": cid, "name": name, "pass": bool(ok), "detail": str(detail)}
        checks.append(item)
        return bool(ok)

    a = ledger.get("constants", {})
    check(
        "acceptance-constants",
        "题面全部显式常量写入台账",
        all(a.get(key) == value for key, value in EXPECTED_ACCEPTANCE.items()),
        "比对 " + str(len(EXPECTED_ACCEPTANCE)) + " 个常量",
    )
    check("schema", "台账 schema 版本", ledger.get("schema") == "market-weighing-ledger/v1", ledger.get("schema"))
    check("seed", "固定随机种子", ledger.get("seed") == 20261208, str(ledger.get("seed")))

    originals = ledger.get("originals", [])
    stubs = ledger.get("recipientStubs", [])
    seats = ledger.get("seats", [])
    endpoints = ledger.get("endpoints", [])
    stalls = ledger.get("stalls", [])
    carts = ledger.get("carts", [])
    predecessors = ledger.get("predecessorSignatures", [])
    revisions = ledger.get("revisions", [])
    retries = ledger.get("retries", [])
    pairs = ledger.get("sameNamePairs", [])
    new_orders = ledger.get("newOrders", [])
    requests = ledger.get("pickupRequests", [])
    runs = ledger.get("terminalRuns", [])
    rounds = ledger.get("reviewRounds", [])
    lost_parts = ledger.get("missingOriginalParts", [])
    snapshots = ledger.get("fullLoadCartSnapshot", [])

    check("counts-originals", "原始底联 623 份", len(originals) == a.get("originalStubCount"), f"{len(originals)} 份")
    check("counts-recipient-stubs", "收件人底联 80 份", len(stubs) == a.get("recipientStubCount"), f"{len(stubs)} 份")
    check("counts-seats", "接手席 9 人", len(seats) == a.get("receivingSeatCount"), f"{len(seats)} 席")
    check("counts-endpoints", "领取端 6 个", len(endpoints) == a.get("pickupEndpointCount"), f"{len(endpoints)} 端")
    check("counts-stalls-carts", "地图含 12 摊位与 6 摊车", len(stalls) == 12 and len(carts) == 6,
          f"{len(stalls)} 摊位 / {len(carts)} 摊车")
    check("counts-handover", "前任签件 60 / 正式修订 90",
          len(predecessors) == a.get("predecessorSignedDocumentCount") and
          len(revisions) == a.get("formalRevisionCount"),
          f"{len(predecessors)} 签件 / {len(revisions)} 修订")
    check("counts-retries", "跨席重试 46 次", len(retries) == a.get("crossSeatRetryCount"), f"{len(retries)} 次")
    check("counts-pairs-orders", "同名新单 31 对 / 62 单",
          len(pairs) == a.get("sameNameNewOrderPairs") and len(new_orders) == 62,
          f"{len(pairs)} 对 / {len(new_orders)} 单")
    check("counts-requests", "领取请求 2851 项", len(requests) == a.get("pickupRequestCount"), f"{len(requests)} 项")
    check("counts-runs", "6 次终端复跑", len(runs) == a.get("terminalRunCount"), f"{len(runs)} 次")
    check("counts-events", "每次复跑 150 个交件时刻",
          all(len(run.get("events", [])) == a.get("eventsPerTerminalRun") for run in runs),
          ",".join(str(len(run.get("events", []))) for run in runs))

    original_ids = [o.get("id") for o in originals]
    check("original-id-unique", "原始底联编号唯一", len(set(original_ids)) == len(original_ids),
          f"唯一 {len(set(original_ids))}/{len(original_ids)}")
    original_by_id = {o["id"]: o for o in originals}

    stub_mismatches: list[str] = []
    recipient_box_total = 0
    signature_set: set[str] = set()
    for stub in stubs:
        original = original_by_id.get(stub.get("originalId"))
        recipient_box_total += int(stub.get("signedIntactBoxes", 0))
        signature_set.add(str(stub.get("signature")))
        if (
            original is None
            or stub.get("independent") is not True
            or not stub.get("signature")
            or int(stub["signedIntactBoxes"]) != int(original["intactBoxes"])
        ):
            stub_mismatches.append(str(stub.get("id")))
    check("recipient-independently-signed", "收件人底联独立签验并逐份等于原件完好箱数",
          not stub_mismatches and len(signature_set) == len(stubs),
          f"不一致 {len(stub_mismatches)}；签验合计 {recipient_box_total} 箱；唯一签名 {len(signature_set)}")
    check("recipient-box-total-fixed", "80 份收件底联签验合计为固定复算值 1065 箱",
          recipient_box_total == 1065, f"{recipient_box_total} 箱")

    retry_problems = [
        rt.get("id") for rt in retries
        if rt.get("fromSeatId") == rt.get("toSeatId") or rt.get("resolved") is not True
    ]
    max_clock_delta = max(int(rt.get("receiptClockDeltaMs", 0)) for rt in retries)
    first_clock_delta = int(retries[0]["receiptClockDeltaMs"]) if retries else 0
    check("retry-clock-and-cross-seat", "46 次重试均跨席闭环，首条/最大回执时差 1246 ms",
          not retry_problems and max_clock_delta == 1246 and first_clock_delta == 1246,
          f"异常 {len(retry_problems)}；首条 {first_clock_delta} ms；最大 {max_clock_delta} ms")

    name_groups: dict[str, list[dict[str, Any]]] = {}
    for order in new_orders:
        name_groups.setdefault(str(order.get("customerName")), []).append(order)
    detected_pairs = [name for name, orders in name_groups.items() if len(orders) == 2]
    missed_payments = [
        order.get("id") for order in new_orders
        if order.get("missedPayment") is not False or order.get("paymentStatus") != "paid"
    ]
    pair_links_ok = all(len(pair.get("orderIds", [])) == 2 for pair in pairs)
    check("same-name-identity", "31 对同名客户保持两个独立单号且不合并箱数",
          len(detected_pairs) == 31 and pair_links_ok and len(pairs) == 31,
          f"识别 {len(detected_pairs)} 对；链接完整={pair_links_ok}")
    check("payment-zero-missed", "有效新单漏付零次", not missed_payments, f"漏付 {len(missed_payments)}")

    endpoint_counts: dict[str, int] = {}
    triple_failures = 0
    request_latencies: list[int] = []
    for request in requests:
        endpoint_counts[str(request.get("endpointId"))] = endpoint_counts.get(str(request.get("endpointId")), 0) + 1
        request_latencies.append(int(request["acceptToReceiptMs"]))
        if request.get("tripleVerified") is not True or len(request.get("checks", [])) != 3:
            triple_failures += 1
    expected_endpoint_counts = {"T1": 476, "T2": 475, "T3": 475, "T4": 475, "T5": 475, "T6": 475}
    check("endpoint-distribution", "2851 项请求分布到 6 个领取端",
          endpoint_counts == expected_endpoint_counts, json.dumps(endpoint_counts, ensure_ascii=False, sort_keys=True))
    check("triple-verification", "每项领取请求均完成三核", triple_failures == 0, f"{triple_failures} 项未三核")

    p95 = nearest_rank(request_latencies, 0.95)
    p95_linear = linear_percentile([float(x) for x in request_latencies], 0.95)
    max_latency = max(request_latencies)
    check("latency-p95", "受理到领取回执 P95 ≤ 80 ms",
          p95 <= int(a["p95LatencyLimitMs"]) and max_latency <= int(a["p95LatencyLimitMs"]),
          f"nearest-rank P95={p95} ms；linear P95={p95_linear:.2f} ms；max={max_latency} ms")

    intervals = [
        int(requests[i]["acceptedAtMs"]) - int(requests[i - 1]["acceptedAtMs"])
        for i in range(1, len(requests))
    ]
    mean_interval = sum(intervals) / len(intervals)
    theoretical_interval = 1000.0 / float(a["inputRatePerSecond"])
    check("input-rate", "输入节奏平均为 39 笔/秒",
          abs(mean_interval - theoretical_interval) < 0.05,
          f"平均间隔 {mean_interval:.4f} ms；理论 {theoretical_interval:.4f} ms")

    review_ok = len(rounds) == 3 and all(round_item.get("result") == "pass" for round_item in rounds)
    check("review-rounds", "现场复核三轮且全部通过", review_ok, f"{len(rounds)} 轮")

    event_total = 0
    event_aligned = 0
    recipient_event_rows = 0
    offset_errors: list[str] = []
    duration_seconds: list[float] = []
    for run_index, run in enumerate(runs):
        run_events = run.get("events", [])
        expected_terminal = endpoints[run_index]["id"] if run_index < len(endpoints) else None
        if run.get("terminalId") != expected_terminal:
            offset_errors.append(f"{run.get('id')} terminal {run.get('terminalId')} != {expected_terminal}")
        started_at = int(run.get("startedAtMs", 0))
        for event_index, event in enumerate(run_events):
            event_total += 1
            original = originals[event_index]
            stub = stubs[event_index] if event_index < len(stubs) else None
            original_ok = (
                event.get("originalId") == original["id"]
                and int(event.get("seq", 0)) == event_index + 1
                and int(event["intactBoxes"]) == int(original["intactBoxes"])
                and int(event["occupancyBoxes"]) == int(original["intactBoxes"])
                and event.get("cartId") == original["cartId"]
                and event.get("stallId") == original["stallId"]
            )
            if original_ok:
                event_aligned += 1
            else:
                offset_errors.append(str(event.get("id")))
            recipient_ok = False
            if stub is not None:
                recipient_ok = (
                    event.get("recipientStubId") == stub["id"]
                    and int(event["intactBoxes"]) == int(stub["signedIntactBoxes"])
                )
                if recipient_ok:
                    recipient_event_rows += 1
                else:
                    offset_errors.append(str(event.get("id")) + ":recipient")
            elif event.get("recipientStubId") is not None:
                offset_errors.append(str(event.get("id")) + ":unexpected-stub")

            expected_offset = event_index * float(a["fullLoadLimitSeconds"]) / (int(a["eventsPerTerminalRun"]) - 1)
            if abs(float(event.get("offsetSeconds", 0)) - round(expected_offset, 2)) > 0.011:
                offset_errors.append(f"{event.get('id')}:offset")
        last_event = run_events[-1]
        duration_seconds.append((int(last_event["eventAtMs"]) - started_at) / 1000.0)

    check("event-alignment", "6×150=900 个交件时刻与原件/摊车/箱数逐事件对齐",
          event_total == 900 and event_aligned == 900 and not offset_errors,
          f"{event_aligned}/{event_total} 对齐；问题 {len(offset_errors)}")
    check("recipient-event-alignment", "80 份收件底联在六次复跑中形成 480 行签验观测",
          recipient_event_rows == 80 * 6, f"{recipient_event_rows} 行")
    check("full-load-duration", "每次满载时间线末次为 965 秒",
          all(abs(x - 965.0) < 1e-9 for x in duration_seconds),
          ",".join(f"{x:.3f}" for x in duration_seconds))

    cal = ledger.get("photocopyCalibration", {})
    expected_scale = float(a["photocopyCopiedMm"]) / float(a["photocopyOriginalMm"])
    corrected_100 = 100.0 / float(cal.get("copyScale", 0))
    calibration_ok = (
        math.isclose(float(cal.get("copyScale", 0)), expected_scale, abs_tol=1e-12)
        and math.isclose(float(cal.get("shrinkPercent", 0)), 5.2, abs_tol=1e-9)
        and math.isclose(float(cal.get("restoreScale", 0)), 1 / expected_scale, abs_tol=1e-12)
        and math.isclose(corrected_100, 105.4852320675105, abs_tol=1e-6)
    )
    check("photocopy-ruler", "透明尺复印缩至 0.948（缩小 5.2%）并可按 1/s 还原",
          calibration_ok,
          f"s={float(cal.get('copyScale', 0)):.6f}；校正100mm={corrected_100:.3f}mm")

    full_load_bad = [
        item.get("cartId") for item in snapshots
        if int(item.get("loadedBoxes", 0)) != int(item.get("capacityBoxes", 0))
        or int(item.get("capacityBoxes", 0)) != 24
    ]
    check("cart-full-load", "6 辆摊车满载 24/24 箱",
          len(snapshots) == 6 and not full_load_bad,
          ",".join(f"{item.get('cartId')}={item.get('loadedBoxes')}/{item.get('capacityBoxes')}" for item in snapshots))

    lost_ok = len(lost_parts) == 7 and all(item.get("includedInRecipientCount") is False for item in lost_parts)
    check("missing-original-parts", "7 件原件失联零件隔离且不计入收件底联", lost_ok, f"{len(lost_parts)} 件")

    extent = ledger.get("map", {}).get("extent", {})
    def inside_extent(point: dict[str, Any]) -> bool:
        return (
            float(extent.get("lonMin", -999)) <= float(point["lon"]) <= float(extent.get("lonMax", 999))
            and float(extent.get("latMin", -999)) <= float(point["lat"]) <= float(extent.get("latMax", 999))
        )
    geography_points = endpoints + stalls + carts
    check("market-geography", "摊位/摊车/领取端坐标均在市集画布范围内",
          bool(extent) and all(inside_extent(p) for p in geography_points),
          f"{len(geography_points)} 个地图实体")

    original_box_sum = sum(int(o["intactBoxes"]) for o in originals)
    metrics = {
        "originalCount": len(originals),
        "recipientStubCount": len(stubs),
        "recipientSignedBoxTotal": recipient_box_total,
        "originalIntactBoxSum": original_box_sum,
        "crossSeatRetryCount": len(retries),
        "sameNamePairCount": len(pairs),
        "newOrderCount": len(new_orders),
        "pickupRequestCount": len(requests),
        "pickupP95Ms": p95,
        "pickupP95LinearMs": round(p95_linear, 2),
        "pickupMaxLatencyMs": max_latency,
        "eventRowCount": event_total,
        "alignedEventRows": event_aligned,
        "recipientEventRows": recipient_event_rows,
        "fullLoadDurationSeconds": max(duration_seconds) if duration_seconds else 0,
        "photocopyScale": float(cal.get("copyScale", 0)),
        "photocopyShrinkPercent": float(cal.get("shrinkPercent", 0)),
    }
    return checks, metrics


def main(argv: list[str]) -> int:
    ledger_path = Path(argv[1]).resolve() if len(argv) > 1 else DEFAULT_LEDGER
    ledger = load_ledger(ledger_path)
    checks, metrics = verify(ledger)
    passed = sum(1 for item in checks if item["pass"])
    failed = len(checks) - passed
    report = {
        "schema": "market-verification-report/v1",
        "tool": "tools/verify_market.py",
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "ledgerPath": str(ledger_path.relative_to(ROOT)) if str(ledger_path).startswith(str(ROOT)) else str(ledger_path),
        "summary": {
            "total": len(checks),
            "passed": passed,
            "failed": failed,
            "allPass": failed == 0,
        },
        "metrics": metrics,
        "checks": checks,
    }
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    for item in checks:
        print(("  PASS " if item["pass"] else "  FAIL ") + item["id"] + " — " + item["name"] + "：" + item["detail"])
    print(f"\nPython 市集独立核对：{passed}/{len(checks)} 项通过，{failed} 项失败")
    print("报告已写入 " + str(REPORT_PATH.relative_to(ROOT)))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
