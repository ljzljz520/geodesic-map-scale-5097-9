#!/usr/bin/env node
/*
 * verify_market.cjs — Node 侧市集台账核对器。
 *
 * 读取 tools/generate_market_ledger.cjs 生成的 data/market_ledger.json，
 * 用本文件内的独立计数/对齐逻辑复核关键不变量，同时调用共享内核的
 * reconcileLedger 做第二轮检查，并写出 data/market_node_verification_report.json。
 *
 * 用法：node tools/verify_market.cjs [ledger.json]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const Market = require('../assets/market.js');

const ROOT = path.resolve(__dirname, '..');
const ledgerPath = process.argv[2] || path.join(ROOT, 'data', 'market_ledger.json');
const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
const A = ledger.constants;

const checks = [];
let failed = 0;
function check(id, name, ok, detail) {
  checks.push({ id: id, name: name, pass: !!ok, detail: String(detail) });
  if (!ok) failed++;
  console.log((ok ? '  PASS ' : '  FAIL ') + id + ' — ' + name + (detail ? '：' + detail : ''));
}

function nearestRank(values, q) {
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.ceil(q * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, index))];
}

function countBy(list, keyFn) {
  const map = {};
  list.forEach((item) => {
    const key = keyFn(item);
    map[key] = (map[key] || 0) + 1;
  });
  return map;
}

console.log('[market-verify] ' + path.relative(ROOT, ledgerPath));

check('schema', '台账 schema 版本', ledger.schema === 'market-weighing-ledger/v1', ledger.schema);
check('seed', '固定种子可复现', ledger.seed === 20261208, String(ledger.seed));
check('original-count', '原始底联 623 份', ledger.originals.length === A.originalStubCount, ledger.originals.length + '');
check('recipient-count', '收件人底联 80 份', ledger.recipientStubs.length === A.recipientStubCount, ledger.recipientStubs.length + '');
check('seat-count', '接手席 9 人', ledger.seats.length === A.receivingSeatCount, ledger.seats.length + '');
check('endpoint-count', '领取端 6 个', ledger.endpoints.length === A.pickupEndpointCount, ledger.endpoints.length + '');
check('stall-count', '摊位 12 个', ledger.stalls.length === 12, ledger.stalls.length + '');
check('cart-count', '过磅摊车 6 辆', ledger.carts.length === 6, ledger.carts.length + '');
check('predecessor-count', '前任签件 60 份', ledger.predecessorSignatures.length === A.predecessorSignedDocumentCount, ledger.predecessorSignatures.length + '');
check('revision-count', '正式修订 90 份', ledger.revisions.length === A.formalRevisionCount, ledger.revisions.length + '');
check('retry-count', '跨席重试 46 次', ledger.retries.length === A.crossSeatRetryCount, ledger.retries.length + '');
check('pair-count', '同名新单 31 对', ledger.sameNamePairs.length === A.sameNameNewOrderPairs, ledger.sameNamePairs.length + '');
check('new-order-count', '同名对对应 62 张新单', ledger.newOrders.length === A.sameNameNewOrderPairs * 2, ledger.newOrders.length + '');
check('review-rounds', '现场复核三轮', ledger.reviewRounds.length === A.fieldReviewRounds && ledger.reviewRounds.every((r) => r.result === 'pass'), ledger.reviewRounds.length + ' 轮');
check('request-count', '领取请求 2851 项', ledger.pickupRequests.length === A.pickupRequestCount, ledger.pickupRequests.length + '');
check('run-shape', '6×150 交件时刻', ledger.terminalRuns.length === A.terminalRunCount && ledger.terminalRuns.every((r) => r.events.length === A.eventsPerTerminalRun),
  ledger.terminalRuns.length + ' 次 × ' + A.eventsPerTerminalRun);

const originalById = new Map(ledger.originals.map((o) => [o.id, o]));
const duplicateIds = ledger.originals.length - originalById.size;
check('original-id-unique', '原始底联编号唯一', duplicateIds === 0, duplicateIds + ' 个重复');

let stubMismatch = 0;
let recipientBoxSum = 0;
const signatureSet = new Set();
ledger.recipientStubs.forEach((s) => {
  const o = originalById.get(s.originalId);
  recipientBoxSum += s.signedIntactBoxes;
  signatureSet.add(s.signature);
  if (!o || !s.independent || !s.signature || s.signedIntactBoxes !== o.intactBoxes) stubMismatch++;
});
check('recipient-signature-reconcile', '80 份收件底联独立签验且与原件箱数一致', stubMismatch === 0,
  '不一致 ' + stubMismatch + '；签验箱数合计 ' + recipientBoxSum + '；唯一签名 ' + signatureSet.size);

const retrySameSeat = ledger.retries.filter((r) => r.fromSeatId === r.toSeatId || !r.resolved).length;
const maxClockDelta = Math.max(...ledger.retries.map((r) => r.receiptClockDeltaMs));
check('cross-seat-retries', '46 次重试跨席闭环且最大时差 1246 ms', retrySameSeat === 0 && maxClockDelta === A.receiptClockDeltaMs,
  '异常 ' + retrySameSeat + '；max=' + maxClockDelta + ' ms；首条=' + ledger.retries[0].receiptClockDeltaMs + ' ms');

const nameCounts = countBy(ledger.newOrders, (o) => o.customerName);
const namedPairs = Object.values(nameCounts).filter((n) => n === 2).length;
const missed = ledger.newOrders.filter((o) => o.missedPayment || o.paymentStatus !== 'paid').length;
check('same-name-pairs', '31 对同名新单可识别且独立', namedPairs === A.sameNameNewOrderPairs && ledger.sameNamePairs.every((p) => p.orderIds.length === 2),
  '识别 ' + namedPairs + ' 对');
check('missed-payment-zero', '有效新单漏付零次', missed === A.missedPaymentCount, missed + ' 笔');

const endpointCounts = countBy(ledger.pickupRequests, (q) => q.endpointId);
const expectedEndpoints = { T1: 476, T2: 475, T3: 475, T4: 475, T5: 475, T6: 475 };
const endpointOk = Object.keys(expectedEndpoints).every((id) => endpointCounts[id] === expectedEndpoints[id]);
check('endpoint-distribution', '2851 项请求均衡分布到 6 端', endpointOk, JSON.stringify(endpointCounts));

const tripleBad = ledger.pickupRequests.filter((q) => !q.tripleVerified || q.checks.length !== A.verificationChecks).length;
check('triple-check', '每项请求三核', tripleBad === 0, tripleBad + ' 项异常');

const latencies = ledger.pickupRequests.map((q) => q.acceptToReceiptMs);
const p95 = nearestRank(latencies, 0.95);
const maxLatency = Math.max(...latencies);
check('p95-latency', '受理到领取回执 P95 ≤ 80 ms', p95 <= A.p95LatencyLimitMs && maxLatency <= A.p95LatencyLimitMs,
  'P95=' + p95 + ' ms；max=' + maxLatency + ' ms');

const intervals = [];
for (let i = 1; i < ledger.pickupRequests.length; i++) {
  intervals.push(ledger.pickupRequests[i].acceptedAtMs - ledger.pickupRequests[i - 1].acceptedAtMs);
}
const meanInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
check('input-rate-39', '输入节奏平均 39 笔/秒', Math.abs(meanInterval - 1000 / A.inputRatePerSecond) < 0.05,
  'mean=' + meanInterval.toFixed(4) + ' ms');

let eventRows = 0;
let alignedRows = 0;
let recipientRows = 0;
const runTerminalOk = ledger.terminalRuns.every((run, ri) => run.terminalId === ledger.endpoints[ri].id);
ledger.terminalRuns.forEach((run) => {
  run.events.forEach((ev, i) => {
    eventRows++;
    const original = ledger.originals[i];
    const stub = ledger.recipientStubs[i] || null;
    const originalOk = ev.originalId === original.id && ev.seq === i + 1 &&
      ev.intactBoxes === original.intactBoxes && ev.occupancyBoxes === original.intactBoxes &&
      ev.cartId === original.cartId && ev.stallId === original.stallId;
    if (originalOk) alignedRows++;
    if (stub && ev.recipientStubId === stub.id && ev.intactBoxes === stub.signedIntactBoxes) recipientRows++;
    const expectedOffset = i * A.fullLoadLimitSeconds / (A.eventsPerTerminalRun - 1);
    if (Math.abs(ev.offsetSeconds - Math.round(expectedOffset * 100) / 100) > 0.011) {
      throw new Error('offset mismatch ' + ev.id + ' ' + ev.offsetSeconds + ' vs ' + expectedOffset);
    }
  });
});
check('event-alignment', '900 个交件事件逐事件对齐原件/摊车/箱数', eventRows === 900 && alignedRows === 900 && runTerminalOk,
  alignedRows + '/' + eventRows + '；终端顺序=' + runTerminalOk);
check('recipient-event-observations', '80 份底联 × 6 次复跑 = 480 行签验观测', recipientRows === A.recipientStubCount * A.terminalRunCount,
  recipientRows + ' 行');

const lastOffsets = ledger.terminalRuns.map((r) => r.events[r.events.length - 1].offsetSeconds);
check('full-load-965', '每次复跑末次时刻为 965 秒', lastOffsets.every((x) => Math.abs(x - A.fullLoadLimitSeconds) < 1e-9),
  lastOffsets.join(', '));

const cal = ledger.photocopyCalibration;
const expectedScale = A.photocopyCopiedMm / A.photocopyOriginalMm;
check('photocopy-calibration', '透明尺复印缩放 0.948、缩小 5.2%、可还原',
  Math.abs(cal.copyScale - expectedScale) < 1e-12 && Math.abs(cal.shrinkPercent - 5.2) < 1e-9 &&
  Math.abs((100 / cal.copyScale) - 105.4852320675) < 1e-6,
  's=' + cal.copyScale.toFixed(6) + '；shrink=' + cal.shrinkPercent.toFixed(2) + '%；100mm→' + (100 / cal.copyScale).toFixed(3) + 'mm');

const fullLoadBad = ledger.fullLoadCartSnapshot.filter((c) => c.loadedBoxes !== c.capacityBoxes || c.capacityBoxes !== 24).length;
check('cart-full-load', '6 辆摊车满载 24/24 箱', ledger.fullLoadCartSnapshot.length === 6 && fullLoadBad === 0,
  ledger.fullLoadCartSnapshot.map((c) => c.cartId + ':' + c.loadedBoxes + '/' + c.capacityBoxes).join(', '));

const lostCount = ledger.missingOriginalParts.length;
const lostExcluded = ledger.missingOriginalParts.every((p) => p.includedInRecipientCount === false);
check('missing-parts-isolated', '7 件原件失联零件隔离且不计入收件底联', lostCount === 7 && lostExcluded, lostCount + ' 件');

const kernel = Market.reconcileLedger(ledger);
check('shared-kernel-reconcile', '共享 Market.reconcileLedger 全部通过', kernel.ok, kernel.passed + '/' + kernel.checks.length);

const report = {
  schema: 'market-node-verification-report/v1',
  tool: 'tools/verify_market.cjs',
  generatedAtUtc: new Date().toISOString(),
  ledgerPath: path.relative(ROOT, ledgerPath),
  summary: { total: checks.length, passed: checks.length - failed, failed: failed, allPass: failed === 0 },
  recipientSignedBoxTotal: recipientBoxSum,
  pickupP95Ms: p95,
  pickupMaxLatencyMs: maxLatency,
  eventRows: eventRows,
  alignedEventRows: alignedRows,
  recipientEventRows: recipientRows,
  checks: checks
};
const reportPath = path.join(ROOT, 'data', 'market_node_verification_report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

console.log('\nNode 市集核对结果：' + report.summary.passed + '/' + report.summary.total + ' 通过；报告 ' + path.relative(ROOT, reportPath));
process.exit(failed === 0 && kernel.ok ? 0 : 1);
