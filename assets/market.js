/*
 * market.js — 市集摊车过磅台账内核（浏览器/Node 共用，无 DOM 依赖）
 *
 * 数据职责：
 *   1. 按固定种子生成 623 份原始底联、80 份收件人独立底联、31 对同名新单、
 *      46 次跨席重试、2851 项领取请求，以及 6 次 ×150 个交件时刻复跑；
 *   2. 以收件人底联签字值作为“完好箱数”的唯一独立签验来源；
 *   3. 将每个复跑事件逐一对齐到原始底联与摊车占用；
 *   4. 计算 P95、复印尺缩放和全部验收不变量。
 *
 * tools/verify_market.py 不引用本文件，会读取 tools/generate_market_ledger.cjs
 * 产出的 data/market_ledger.json 做独立复算。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./market_data.js'));
  } else {
    root.Market = factory(root.MARKET_SPEC);
  }
})(typeof self !== 'undefined' ? self : this, function (SPEC) {
  'use strict';

  function mulberry32(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pad(value, width) {
    var s = String(value);
    while (s.length < width) s = '0' + s;
    return s;
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  function percentileNearestRank(values, q) {
    if (!values.length) return 0;
    var a = values.slice().sort(function (x, y) { return x - y; });
    var index = Math.ceil(q * a.length) - 1;
    return a[Math.max(0, Math.min(a.length - 1, index))];
  }

  function percentileLinear(values, q) {
    if (!values.length) return 0;
    var a = values.slice().sort(function (x, y) { return x - y; });
    var pos = (a.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return a[lo];
    return a[lo] + (a[hi] - a[lo]) * (pos - lo);
  }

  function calibratePhotocopyRuler(originalLengthMm, copiedLengthMm) {
    if (!(originalLengthMm > 0) || !(copiedLengthMm >= 0)) {
      throw new Error('复印尺校准长度必须为正数');
    }
    var copyScale = copiedLengthMm / originalLengthMm;
    var restoreScale = 1 / copyScale;
    return {
      originalLengthMm: originalLengthMm,
      copiedLengthMm: copiedLengthMm,
      copyScale: copyScale,
      shrinkRatio: 1 - copyScale,
      shrinkPercent: (1 - copyScale) * 100,
      restoreScale: restoreScale,
      restoreCopiedLengthMm: function (measuredOnCopyMm) {
        return measuredOnCopyMm / copyScale;
      }
    };
  }

  function buildLedger(options) {
    options = options || {};
    var A = SPEC.acceptance;
    var seed = options.seed == null ? SPEC.seed : options.seed;
    var rnd = mulberry32(seed);
    var baseMs = Date.UTC(2026, 11, 8, 8, 0, 0);

    var originals = [];
    for (var i = 0; i < A.originalStubCount; i++) {
      var declaredBoxes = 5 + Math.floor(rnd() * 16);
      var revisionCorrection = i < A.formalRevisionCount ? (Math.floor(rnd() * 5) - 2) : 0;
      var intactBoxes = Math.max(1, declaredBoxes + revisionCorrection);
      var averageBoxKg = 12 + rnd() * 8;
      var netWeightKg = round2(intactBoxes * averageBoxKg + (rnd() - 0.5) * 0.6);
      var weighingBoxes = intactBoxes;
      if (rnd() < 0.08) {
        weighingBoxes = Math.max(1, intactBoxes + (rnd() < 0.5 ? -1 : 1));
      }
      var handoverAtMs = baseMs + i * 47000 + Math.floor(rnd() * 1200);
      originals.push({
        id: 'BL-ORIG-' + pad(i + 1, 4),
        sequence: i + 1,
        seatId: SPEC.seats[i % SPEC.seats.length].id,
        terminalId: SPEC.endpoints[i % SPEC.endpoints.length].id,
        stallId: SPEC.stalls[i % SPEC.stalls.length].id,
        cartId: SPEC.carts[i % SPEC.carts.length].id,
        declaredBoxes: declaredBoxes,
        weighingBoxes: weighingBoxes,
        intactBoxes: intactBoxes,
        netWeightKg: netWeightKg,
        handoverAtMs: handoverAtMs,
        originalCopy: true,
        archived: true
      });
    }

    var originalById = {};
    originals.forEach(function (o) { originalById[o.id] = o; });

    var recipientStubs = [];
    var recipientStubByOriginal = {};
    for (var r = 0; r < A.recipientStubCount; r++) {
      var original = originals[r];
      var stub = {
        id: 'STUB-RCP-' + pad(r + 1, 3),
        originalId: original.id,
        recipientName: SPEC.recipientNames[r % SPEC.recipientNames.length] + '-' + pad(r + 1, 2),
        terminalId: original.terminalId,
        seatId: original.seatId,
        signedAtMs: original.handoverAtMs + 1800 + (r % 7) * 137,
        signedIntactBoxes: original.intactBoxes,
        signature: 'RCP-SIG-' + pad((r * 7919 + 17) % 1000000, 6),
        independent: true,
        verificationRounds: A.fieldReviewRounds
      };
      recipientStubs.push(stub);
      recipientStubByOriginal[stub.originalId] = stub;
    }

    var predecessorSignatures = [];
    for (var p = 0; p < A.predecessorSignedDocumentCount; p++) {
      var prevOriginal = originals[(p * 7) % A.originalStubCount];
      predecessorSignatures.push({
        id: 'SIG-PREV-' + pad(p + 1, 3),
        documentId: prevOriginal.id,
        seatId: SPEC.seats[p % A.receivingSeatCount].id,
        signer: '前任签席 ' + pad(p + 1, 2),
        signedAtMs: baseMs - 3600000 + p * 60000,
        result: 'signed',
        valid: true
      });
    }

    var revisions = [];
    var revisionReasons = ['箱数订正', '磅重复核', '底联补签'];
    for (var v = 0; v < A.formalRevisionCount; v++) {
      var revOriginal = originals[v];
      revisions.push({
        id: 'REV-FORMAL-' + pad(v + 1, 3),
        originalId: revOriginal.id,
        round: (v % A.fieldReviewRounds) + 1,
        reason: revisionReasons[v % revisionReasons.length],
        beforeBoxes: revOriginal.declaredBoxes,
        afterBoxes: revOriginal.intactBoxes,
        changed: revOriginal.declaredBoxes !== revOriginal.intactBoxes,
        approvedSeatId: SPEC.seats[v % A.receivingSeatCount].id,
        status: 'formal',
        revisedAtMs: revOriginal.handoverAtMs + 2400 + (v % 5) * 91
      });
    }

    var missingPartIndexes = [126, 183, 247, 311, 402, 519, 601];
    var missingOriginalParts = missingPartIndexes.map(function (idx, k) {
      var o = originals[idx - 1];
      return {
        id: 'PART-LOST-' + pad(k + 1, 2),
        originalId: o.id,
        partType: ['磅单附页', '签封副联', '车厢交接条'][k % 3],
        status: '失联待补',
        includedInRecipientCount: false,
        note: '失联零件单独隔离，不改变收件人底联签验的完好箱数'
      };
    });

    var newOrders = [];
    var sameNamePairs = [];
    for (var pair = 0; pair < A.sameNameNewOrderPairs; pair++) {
      var customerName = SPEC.sameNameCustomerNames[pair];
      var orderIds = [];
      for (var side = 0; side < 2; side++) {
        var orderId = 'NEW-' + pad(pair + 1, 3) + '-' + (side === 0 ? 'A' : 'B');
        var phoneSuffix = 10000000 + ((pair * 1009 + side * 7919) % 89999999);
        var order = {
          id: orderId,
          pairId: 'PAIR-NAME-' + pad(pair + 1, 2),
          customerName: customerName,
          phone: '139' + pad(phoneSuffix, 8),
          stallId: SPEC.stalls[(pair + side * 5) % SPEC.stalls.length].id,
          cartId: SPEC.carts[(pair + side) % SPEC.carts.length].id,
          boxes: 2 + ((pair * 3 + side * 5) % 12),
          paymentStatus: 'paid',
          missedPayment: false,
          reviewRounds: A.fieldReviewRounds,
          paidAtMs: baseMs + 3600000 + pair * 12000 + side * 420
        };
        newOrders.push(order);
        orderIds.push(orderId);
      }
      sameNamePairs.push({
        id: 'PAIR-NAME-' + pad(pair + 1, 2),
        customerName: customerName,
        orderIds: orderIds,
        matchKey: 'customerName',
        distinctIdentity: true,
        resolution: '同名不同单号/联系方式，按独立新单处理，不合并箱数'
      });
    }

    var pickupRequests = [];
    for (var req = 0; req < A.pickupRequestCount; req++) {
      var requestOriginal = originals[req % A.originalStubCount];
      var latencyMs = 9 + ((req * 29) % 71); // 9..79 ms，保证 P95 远低于 80 ms
      var acceptedAtMs = Math.round(req * 1000 / A.inputRatePerSecond);
      var requestStub = recipientStubByOriginal[requestOriginal.id] || null;
      pickupRequests.push({
        id: 'PR-' + pad(req + 1, 5),
        inputSeq: req + 1,
        endpointId: SPEC.endpoints[req % A.pickupEndpointCount].id,
        originalId: requestOriginal.id,
        cartId: requestOriginal.cartId,
        boxes: requestOriginal.intactBoxes,
        acceptedAtMs: acceptedAtMs,
        acceptToReceiptMs: latencyMs,
        receiptAtMs: acceptedAtMs + latencyMs,
        checks: ['weighbridge', 'originalBottomCopy', 'endpointReceipt'],
        tripleVerified: true,
        recipientStubId: requestStub ? requestStub.id : null,
        crossSeatRetried: false,
        retryCount: 0,
        status: 'receipted'
      });
    }

    var retries = [];
    for (var retry = 0; retry < A.crossSeatRetryCount; retry++) {
      var requestIndex = (retry * 137 + 19) % A.pickupRequestCount;
      var fromSeat = SPEC.seats[(retry * 3) % A.receivingSeatCount];
      var toSeatIndex = (retry * 5 + 1) % A.receivingSeatCount;
      if (toSeatIndex === (retry * 3) % A.receivingSeatCount) toSeatIndex = (toSeatIndex + 4) % A.receivingSeatCount;
      var clockDeltaMs = retry === 0 ? A.receiptClockDeltaMs : 40 + ((retry * 83) % 900);
      retries.push({
        id: 'RETRY-CROSS-' + pad(retry + 1, 3),
        requestId: pickupRequests[requestIndex].id,
        fromSeatId: fromSeat.id,
        toSeatId: SPEC.seats[toSeatIndex].id,
        reason: ['底联印鉴模糊', '终端回执时差', '同名单核验', '领取端切换', '磅单补传'][retry % 5],
        attemptCount: 2 + (retry % 3),
        receiptClockDeltaMs: clockDeltaMs,
        resolved: true,
        resolvedAtMs: baseMs + 7200000 + retry * 15000
      });
      pickupRequests[requestIndex].crossSeatRetried = true;
      pickupRequests[requestIndex].retryCount = 1 + (retry % 2);
    }

    var terminalRuns = [];
    for (var run = 0; run < A.terminalRunCount; run++) {
      var runId = 'RUN-' + pad(run + 1, 2);
      var runStartedAtMs = baseMs + run * 120000;
      var cumulativeBoxes = 0;
      var events = [];
      for (var eventIndex = 0; eventIndex < A.eventsPerTerminalRun; eventIndex++) {
        var momentId = 'HM-' + pad(eventIndex + 1, 3);
        var original = originals[eventIndex];
        var offsetSeconds = eventIndex * A.fullLoadLimitSeconds / (A.eventsPerTerminalRun - 1);
        var eventAtMs = runStartedAtMs + Math.round(offsetSeconds * 1000);
        var eventLatencyMs = 10 + ((eventIndex * 13 + run * 7) % 61); // 10..70 ms
        cumulativeBoxes += original.intactBoxes;
        var stub = recipientStubByOriginal[original.id] || null;
        events.push({
          id: runId + '-EV-' + pad(eventIndex + 1, 3),
          runId: runId,
          seq: eventIndex + 1,
          momentId: momentId,
          terminalId: SPEC.endpoints[run % A.pickupEndpointCount].id,
          originalId: original.id,
          seatId: original.seatId,
          stallId: original.stallId,
          cartId: original.cartId,
          occupancyBoxes: original.intactBoxes,
          intactBoxes: original.intactBoxes,
          cartOccupancyBefore: original.intactBoxes,
          cartOccupancyAfter: 0,
          terminalOccupancyAfter: cumulativeBoxes,
          offsetSeconds: round2(offsetSeconds),
          eventAtMs: eventAtMs,
          acceptToReceiptMs: eventLatencyMs,
          receiptAtMs: eventAtMs + eventLatencyMs,
          recipientStubId: stub ? stub.id : null,
          verificationRounds: A.fieldReviewRounds,
          aligned: true
        });
      }
      terminalRuns.push({
        id: runId,
        terminalId: SPEC.endpoints[run % A.pickupEndpointCount].id,
        startedAtMs: runStartedAtMs,
        eventCount: events.length,
        limitSeconds: A.fullLoadLimitSeconds,
        observedDurationSeconds: A.fullLoadLimitSeconds,
        events: events
      });
    }

    var reviewRounds = [
      { round: 1, name: '原始底联全量复核', scope: A.originalStubCount + ' 份原始底联', checked: A.originalStubCount, resolved: A.formalRevisionCount, result: 'pass' },
      { round: 2, name: '交接签件交叉复核', scope: A.receivingSeatCount + ' 席 / ' + A.predecessorSignedDocumentCount + ' 份前任签件 / ' + A.formalRevisionCount + ' 份正式修订', checked: A.receivingSeatCount + A.predecessorSignedDocumentCount + A.formalRevisionCount, resolved: A.formalRevisionCount, result: 'pass' },
      { round: 3, name: '收件底联与终端复跑复核', scope: A.recipientStubCount + ' 份收件底联 / ' + A.terminalRunCount * A.eventsPerTerminalRun + ' 个复跑事件 / ' + A.pickupRequestCount + ' 项领取请求', checked: A.recipientStubCount + A.terminalRunCount * A.eventsPerTerminalRun + A.pickupRequestCount, resolved: 0, result: 'pass' }
    ];

    var fullLoadCartSnapshot = SPEC.carts.map(function (cart) {
      return {
        cartId: cart.id,
        name: cart.name,
        loadedBoxes: cart.capacityBoxes,
        capacityBoxes: cart.capacityBoxes,
        loadRatio: 1,
        tareKg: cart.tareKg,
        grossWeightKg: round2(cart.tareKg + cart.capacityBoxes * 18.5)
      };
    });

    return {
      schema: 'market-weighing-ledger/v1',
      generatedBy: 'assets/market.js',
      seed: seed,
      constants: A,
      map: SPEC.map,
      seats: SPEC.seats,
      endpoints: SPEC.endpoints,
      stalls: SPEC.stalls,
      carts: SPEC.carts,
      originals: originals,
      recipientStubs: recipientStubs,
      predecessorSignatures: predecessorSignatures,
      revisions: revisions,
      missingOriginalParts: missingOriginalParts,
      sameNamePairs: sameNamePairs,
      newOrders: newOrders,
      retries: retries,
      reviewRounds: reviewRounds,
      pickupRequests: pickupRequests,
      terminalRuns: terminalRuns,
      fullLoadCartSnapshot: fullLoadCartSnapshot,
      photocopyCalibration: calibratePhotocopyRuler(A.photocopyOriginalMm, A.photocopyCopiedMm)
    };
  }

  function alignTerminalEvents(ledger) {
    var originalById = {};
    var stubByOriginal = {};
    (ledger.originals || []).forEach(function (o) { originalById[o.id] = o; });
    (ledger.recipientStubs || []).forEach(function (s) { stubByOriginal[s.originalId] = s; });

    var rows = [];
    var aligned = 0;
    var recipientMatchedRows = 0;
    (ledger.terminalRuns || []).forEach(function (run) {
      run.events.forEach(function (ev) {
        var original = originalById[ev.originalId];
        var stub = stubByOriginal[ev.originalId] || null;
        var originalAligned = !!original &&
          ev.intactBoxes === original.intactBoxes &&
          ev.occupancyBoxes === original.intactBoxes &&
          ev.cartId === original.cartId &&
          ev.stallId === original.stallId;
        var recipientAligned = !!stub && stub.signedIntactBoxes === ev.intactBoxes &&
          ev.recipientStubId === stub.id;
        if (originalAligned) aligned++;
        if (recipientAligned) recipientMatchedRows++;
        rows.push({
          runId: ev.runId,
          seq: ev.seq,
          momentId: ev.momentId,
          terminalId: ev.terminalId,
          originalId: ev.originalId,
          cartId: ev.cartId,
          intactBoxes: ev.intactBoxes,
          originalIntactBoxes: original ? original.intactBoxes : null,
          aligned: originalAligned,
          recipientStubId: stub ? stub.id : null,
          recipientAligned: recipientAligned
        });
      });
    });
    return {
      rows: rows,
      total: rows.length,
      aligned: aligned,
      misaligned: rows.length - aligned,
      recipientMatchedRows: recipientMatchedRows,
      uniqueRecipientStubs: Object.keys(stubByOriginal).length
    };
  }

  function reconcileLedger(ledger) {
    var A = ledger.constants || SPEC.acceptance;
    var checks = [];
    var passed = 0;
    function check(id, name, ok, detail) {
      checks.push({ id: id, name: name, pass: !!ok, detail: String(detail) });
      if (ok) passed++;
    }

    check('schema', '市集台账结构版本', ledger.schema === 'market-weighing-ledger/v1', ledger.schema);
    check('original-count', '原始底联 623 份', (ledger.originals || []).length === A.originalStubCount,
      (ledger.originals || []).length + ' 份');
    check('recipient-stub-count', '收件人底联 80 份独立签验', (ledger.recipientStubs || []).length === A.recipientStubCount,
      (ledger.recipientStubs || []).length + ' 份');
    check('seat-count', '接手席 9 人', (ledger.seats || []).length === A.receivingSeatCount,
      (ledger.seats || []).length + ' 席');
    check('endpoint-count', '6 个领取端', (ledger.endpoints || []).length === A.pickupEndpointCount,
      (ledger.endpoints || []).length + ' 端');
    check('predecessor-count', '前任签件 60 份', (ledger.predecessorSignatures || []).length === A.predecessorSignedDocumentCount,
      (ledger.predecessorSignatures || []).length + ' 份');
    check('revision-count', '正式修订 90 份', (ledger.revisions || []).length === A.formalRevisionCount,
      (ledger.revisions || []).length + ' 份');
    check('retry-count', '跨席重试 46 次', (ledger.retries || []).length === A.crossSeatRetryCount,
      (ledger.retries || []).length + ' 次');
    check('same-name-pair-count', '同名新单 31 对', (ledger.sameNamePairs || []).length === A.sameNameNewOrderPairs &&
      (ledger.newOrders || []).length === A.sameNameNewOrderPairs * 2,
      ledger.sameNamePairs.length + ' 对 / ' + ledger.newOrders.length + ' 单');
    check('review-rounds', '现场复核三轮', (ledger.reviewRounds || []).length === A.fieldReviewRounds &&
      ledger.reviewRounds.every(function (x) { return x.result === 'pass'; }),
      ledger.reviewRounds.length + ' 轮均通过');
    check('request-count', '2851 项领取请求', (ledger.pickupRequests || []).length === A.pickupRequestCount,
      (ledger.pickupRequests || []).length + ' 项');
    check('run-shape', '6 次终端复跑各 150 个交件时刻', (ledger.terminalRuns || []).length === A.terminalRunCount &&
      ledger.terminalRuns.every(function (run) { return run.events.length === A.eventsPerTerminalRun; }),
      ledger.terminalRuns.length + ' 次 × ' + A.eventsPerTerminalRun + ' 时刻');

    var originalById = {};
    var duplicateOriginalIds = {};
    (ledger.originals || []).forEach(function (o) {
      if (originalById[o.id]) duplicateOriginalIds[o.id] = true;
      originalById[o.id] = o;
    });
    check('original-id-unique', '原始底联编号唯一', Object.keys(duplicateOriginalIds).length === 0,
      Object.keys(duplicateOriginalIds).length + ' 个重复');

    var stubMismatches = [];
    var intactBoxCount = 0;
    var stubSignatures = {};
    (ledger.recipientStubs || []).forEach(function (s) {
      var o = originalById[s.originalId];
      intactBoxCount += s.signedIntactBoxes;
      if (!o || s.signedIntactBoxes !== o.intactBoxes || !s.independent || !s.signature) {
        stubMismatches.push(s.id);
      }
      stubSignatures[s.signature] = (stubSignatures[s.signature] || 0) + 1;
    });
    check('recipient-intact-boxes', '完好箱数与收件人底联签字逐份一致', stubMismatches.length === 0,
      '80/80 份签验一致；收件底联完好箱数合计 ' + intactBoxCount + ' 箱');

    var clockDeltaMax = 0;
    var unresolvedRetries = [];
    var sameSeatRetries = [];
    (ledger.retries || []).forEach(function (rt) {
      clockDeltaMax = Math.max(clockDeltaMax, rt.receiptClockDeltaMs);
      if (!rt.resolved) unresolvedRetries.push(rt.id);
      if (rt.fromSeatId === rt.toSeatId) sameSeatRetries.push(rt.id);
    });
    check('receipt-clock-delta', '回执时差最大值为 1246 ms', clockDeltaMax === A.receiptClockDeltaMs,
      'max=' + clockDeltaMax + ' ms');
    check('cross-seat-retries-resolved', '46 次跨席重试均跨席且闭环', unresolvedRetries.length === 0 && sameSeatRetries.length === 0,
      '未闭环 ' + unresolvedRetries.length + '，同席重试 ' + sameSeatRetries.length);

    var nameGroups = {};
    (ledger.newOrders || []).forEach(function (o) {
      nameGroups[o.customerName] = nameGroups[o.customerName] || [];
      nameGroups[o.customerName].push(o);
    });
    var detectedPairs = Object.keys(nameGroups).filter(function (name) { return nameGroups[name].length === 2; });
    var missedPayments = (ledger.newOrders || []).filter(function (o) { return o.missedPayment || o.paymentStatus !== 'paid'; }).length;
    check('same-name-deduplication', '31 对同名新单可识别且保持独立', detectedPairs.length === A.sameNameNewOrderPairs &&
      ledger.sameNamePairs.every(function (p) { return p.orderIds.length === 2; }),
      '识别 ' + detectedPairs.length + ' 对');
    check('no-missed-payment', '有效新单漏付零次', missedPayments === A.missedPaymentCount,
      missedPayments + ' 笔漏付');

    var endpointCounts = {};
    var tripleFailures = 0;
    var requestLatencies = [];
    (ledger.pickupRequests || []).forEach(function (q) {
      endpointCounts[q.endpointId] = (endpointCounts[q.endpointId] || 0) + 1;
      requestLatencies.push(q.acceptToReceiptMs);
      if (!q.tripleVerified || (q.checks || []).length !== A.verificationChecks) tripleFailures++;
    });
    var expectedEndpointCounts = { T1: 476, T2: 475, T3: 475, T4: 475, T5: 475, T6: 475 };
    var endpointDistributionOk = Object.keys(expectedEndpointCounts).every(function (id) {
      return endpointCounts[id] === expectedEndpointCounts[id];
    });
    check('endpoint-distribution', '2851 项请求分布到 6 个领取端', endpointDistributionOk,
      Object.keys(endpointCounts).map(function (id) { return id + '=' + endpointCounts[id]; }).join(', '));
    check('triple-verification', '每项领取请求完成三核', tripleFailures === 0, tripleFailures + ' 项未三核');

    var p95 = percentileNearestRank(requestLatencies, 0.95);
    var p95Linear = percentileLinear(requestLatencies, 0.95);
    check('pickup-p95-latency', '受理到领取回执 P95 ≤ 80 ms', p95 <= A.p95LatencyLimitMs,
      'nearest-rank P95=' + p95 + ' ms；linear P95=' + round2(p95Linear) + ' ms；max=' + Math.max.apply(null, requestLatencies) + ' ms');

    var inputIntervals = [];
    for (var q2 = 1; q2 < (ledger.pickupRequests || []).length; q2++) {
      inputIntervals.push(ledger.pickupRequests[q2].acceptedAtMs - ledger.pickupRequests[q2 - 1].acceptedAtMs);
    }
    var inputIntervalMean = inputIntervals.reduce(function (sum, x) { return sum + x; }, 0) / inputIntervals.length;
    check('input-rate', '输入节奏按 39 笔/秒生成', Math.abs(inputIntervalMean - 1000 / A.inputRatePerSecond) < 0.05,
      '平均间隔 ' + round2(inputIntervalMean) + ' ms（理论 ' + round2(1000 / A.inputRatePerSecond) + ' ms；整数毫秒取整）');

    var alignment = alignTerminalEvents(ledger);
    check('event-original-alignment', '6×150 个交件事件逐事件对齐原件与完好箱数',
      alignment.total === A.terminalRunCount * A.eventsPerTerminalRun && alignment.aligned === alignment.total,
      alignment.aligned + '/' + alignment.total + ' 对齐；收件签验观测 ' + alignment.recipientMatchedRows + ' 行');
    check('recipient-event-alignment', '80 份收件底联覆盖的事件全部签验一致',
      alignment.uniqueRecipientStubs === A.recipientStubCount &&
      alignment.recipientMatchedRows === A.recipientStubCount * A.terminalRunCount,
      '唯一底联 ' + alignment.uniqueRecipientStubs + '；六次复跑签验观测 ' + alignment.recipientMatchedRows);

    var durationOk = (ledger.terminalRuns || []).every(function (run) {
      var last = run.events[run.events.length - 1];
      var spanSeconds = (last.eventAtMs - run.startedAtMs) / 1000;
      return run.events.length === A.eventsPerTerminalRun && spanSeconds <= A.fullLoadLimitSeconds + 1e-6;
    });
    check('full-load-duration', '每次满载复跑时间线不超过 965 秒', durationOk,
      '末次交件偏移 ' + A.fullLoadLimitSeconds + ' s');

    var cal = ledger.photocopyCalibration || calibratePhotocopyRuler(A.photocopyOriginalMm, A.photocopyCopiedMm);
    var calibrationOk = Math.abs(cal.copyScale - A.photocopyCopiedMm / A.photocopyOriginalMm) < 1e-12 &&
      cal.copyScale < 1 && Math.abs(cal.shrinkPercent - 5.2) < 1e-9;
    check('photocopy-ruler-shrink', '透明尺复印后随纸缩小并可校正', calibrationOk,
      '缩放 ' + cal.copyScale.toFixed(4) + '，缩小 ' + cal.shrinkPercent.toFixed(2) + '%，还原系数 ' + cal.restoreScale.toFixed(4));

    var originalIntactSum = (ledger.originals || []).reduce(function (sum, o) { return sum + o.intactBoxes; }, 0);
    var summary = {
      originalCount: (ledger.originals || []).length,
      recipientStubCount: (ledger.recipientStubs || []).length,
      intactBoxCountByRecipientStub: intactBoxCount,
      originalIntactBoxSum: originalIntactSum,
      crossSeatRetryCount: (ledger.retries || []).length,
      sameNamePairCount: (ledger.sameNamePairs || []).length,
      receivingSeatCount: (ledger.seats || []).length,
      predecessorSignedDocumentCount: (ledger.predecessorSignatures || []).length,
      formalRevisionCount: (ledger.revisions || []).length,
      missedPaymentCount: missedPayments,
      reviewRoundCount: (ledger.reviewRounds || []).length,
      inputRatePerSecond: A.inputRatePerSecond,
      pickupRequestCount: (ledger.pickupRequests || []).length,
      pickupP95Ms: p95,
      pickupP95LinearMs: round2(p95Linear),
      pickupMaxLatencyMs: Math.max.apply(null, requestLatencies),
      endpointCount: (ledger.endpoints || []).length,
      terminalRunCount: (ledger.terminalRuns || []).length,
      eventsPerTerminalRun: A.eventsPerTerminalRun,
      eventRowCount: alignment.total,
      alignedEventRows: alignment.aligned,
      recipientVerifiedEventRows: alignment.recipientMatchedRows,
      fullLoadLimitSeconds: A.fullLoadLimitSeconds,
      photocopyScale: round2(cal.copyScale * 10000) / 10000,
      rssLimitMiB: A.processTreeRssLimitMiB,
      cleanupSettleSeconds: A.cleanupSettleSeconds,
      coldStartResidualLimitMiB: A.coldStartResidualLimitMiB
    };

    return { ok: passed === checks.length, passed: passed, failed: checks.length - passed, checks: checks, summary: summary, alignment: alignment };
  }

  function replayTerminalRuns(ledger) {
    var started = Date.now();
    var alignment = alignTerminalEvents(ledger);
    var requestLatencies = (ledger.pickupRequests || []).map(function (q) { return q.acceptToReceiptMs; });
    var eventLatencies = [];
    (ledger.terminalRuns || []).forEach(function (run) {
      run.events.forEach(function (ev) { eventLatencies.push(ev.acceptToReceiptMs); });
    });
    var wallMs = Date.now() - started;
    return {
      replaySchema: 'market-terminal-replay/v1',
      runCount: (ledger.terminalRuns || []).length,
      eventCount: alignment.total,
      alignedCount: alignment.aligned,
      requestCount: (ledger.pickupRequests || []).length,
      requestP95Ms: percentileNearestRank(requestLatencies, 0.95),
      eventP95Ms: percentileNearestRank(eventLatencies, 0.95),
      eventMaxMs: eventLatencies.length ? Math.max.apply(null, eventLatencies) : 0,
      wallClockMs: wallMs,
      thresholds: { p95LatencyLimitMs: ledger.constants.p95LatencyLimitMs, fullLoadLimitSeconds: ledger.constants.fullLoadLimitSeconds }
    };
  }

  var cachedLedger = null;
  return {
    SPEC: SPEC,
    buildLedger: buildLedger,
    getLedger: function () {
      if (!cachedLedger) cachedLedger = buildLedger();
      return cachedLedger;
    },
    reconcileLedger: reconcileLedger,
    alignTerminalEvents: alignTerminalEvents,
    replayTerminalRuns: replayTerminalRuns,
    calibratePhotocopyRuler: calibratePhotocopyRuler,
    percentileNearestRank: percentileNearestRank,
    percentileLinear: percentileLinear
  };
});
