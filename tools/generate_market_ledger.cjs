#!/usr/bin/env node
/*
 * generate_market_ledger.cjs — 由浏览器/Node 共用内核生成 data/market_ledger.json。
 *
 * Python 独立核对器不加载 assets/market.js，只读取本文件产出的 JSON，
 * 从而形成“同一规范、两套实现”的复核链路。
 *
 * 用法：node tools/generate_market_ledger.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const Market = require('../assets/market.js');

const ROOT = path.resolve(__dirname, '..');
const outPath = path.join(ROOT, 'data', 'market_ledger.json');

const ledger = Market.buildLedger();
const result = Market.reconcileLedger(ledger);

if (!result.ok) {
  console.error('市集台账内核核对未通过，拒绝写出 JSON：');
  result.checks.filter((c) => !c.pass).forEach((c) => {
    console.error('  FAIL ' + c.id + ' ' + c.name + ' — ' + c.detail);
  });
  process.exit(1);
}

const payload = Object.assign({}, ledger, {
  exportedAtUtc: new Date().toISOString(),
  generator: 'tools/generate_market_ledger.cjs'
});

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

const s = result.summary;
console.log('已生成 ' + path.relative(ROOT, outPath));
console.log('  原始底联 ' + s.originalCount + '；收件底联 ' + s.recipientStubCount +
  '；收件签验完好箱数 ' + s.intactBoxCountByRecipientStub);
console.log('  领取请求 ' + s.pickupRequestCount + '；P95 ' + s.pickupP95Ms + ' ms；' +
  '复跑事件 ' + s.eventRowCount + '，对齐 ' + s.alignedEventRows);
console.log('  内核检查 ' + result.passed + '/' + result.checks.length + ' 通过');
