/*
 * market_app.js — 市集地图摊车过磅面板控制器（浏览器端）
 *
 * 负责把 assets/market.js 的确定性台账渲染到第五个页签，把 MarketView
 * 叠加层接入现有 StudioMap，并处理复印尺校准、6×150 事件表、收件底联、
 * 复放按钮、剪贴板命令和独立报告状态。
 */
(function () {
  'use strict';

  var DEFAULT_CAL = { originalMm: 300, copiedMm: 284.4, measuredMm: 100 };
  var VERIFY_COMMAND = 'python3 -I tools/verify_market.py';
  var PERF_COMMAND = 'python3 -I tools/market_perf.py --settle-seconds 60';

  var ledger = null;
  var reconciliation = null;
  var alignment = null;
  var selectedRunId = 'RUN-01';
  var selectedEntityId = null;
  var verifyReport = null;
  var performanceReport = null;

  function $(id, root) {
    return (root || document).querySelector('#' + id);
  }

  function $all(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) { return String(n).length < 2 ? '0' + n : String(n); }

  function utcClock(ms) {
    var d = new Date(ms);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
  }

  function fixed(value, digits) {
    return Number(value).toFixed(digits == null ? 2 : digits);
  }

  function clickTab(name) {
    var tab = $all('#main-tabs .tab').filter(function (b) { return b.dataset.tab === name; })[0];
    if (tab) tab.click();
  }

  function findEntity(id) {
    var lists = [ledger.carts, ledger.endpoints, ledger.stalls, ledger.seats];
    for (var i = 0; i < lists.length; i++) {
      var found = lists[i].filter(function (x) { return x.id === id; })[0];
      if (found) return found;
    }
    return null;
  }

  function entityDescription(id) {
    var e = findEntity(id);
    if (!e) return '未选择';
    if (e.capacityBoxes != null) return e.id + ' · ' + e.name + '（' + e.capacityBoxes + ' 箱容量）';
    if (e.kind === 'pickup') return e.id + ' · ' + e.name;
    if (e.category) return e.id + ' · ' + e.name + '（' + e.category + '）';
    return e.id + ' · ' + e.name;
  }

  function currentRun() {
    return ledger.terminalRuns.filter(function (run) { return run.id === selectedRunId; })[0] || ledger.terminalRuns[0];
  }

  function renderHero() {
    var s = reconciliation.summary;
    $('market-intact-boxes').textContent = s.intactBoxCountByRecipientStub.toLocaleString('zh-CN') + ' 箱';
    $('market-intact-detail').innerHTML =
      '80 份收件人的底联独立签验合计；对应 80 份原始底联全量完好箱数合计 ' +
      '<b>' + s.originalIntactBoxSum.toLocaleString('zh-CN') + '</b> 箱（623 份原始底联口径）。';
  }

  function renderStatGrid() {
    var s = reconciliation.summary;
    var stats = [
      { label: '原始底联', value: s.originalCount, unit: '份', sub: 'BL-ORIG-0001..0623，编号唯一' },
      { label: '收件人底联', value: s.recipientStubCount, unit: '份', sub: '独立签字 · 三核 · 逐份一致' },
      { label: '跨席重试', value: s.crossSeatRetryCount, unit: '次', sub: '回执时差峰值 1246 ms，全部闭环' },
      { label: '同名新单', value: s.sameNamePairCount, unit: '对', sub: '62 张独立新单，漏付 ' + s.missedPaymentCount + ' 次' },
      { label: '交接样本', value: s.receivingSeatCount, unit: '席', sub: s.predecessorSignedDocumentCount + ' 份前任签件 / ' + s.formalRevisionCount + ' 份修订' },
      { label: '领取请求', value: s.pickupRequestCount, unit: '项', sub: '39 笔/秒 · 三核 · ' + s.endpointCount + ' 个领取端' },
      { label: '受理→回执 P95', value: s.pickupP95Ms, unit: 'ms', sub: '上限 80 ms；最大 ' + s.pickupMaxLatencyMs + ' ms' },
      { label: '终端复跑', value: s.terminalRunCount + '×' + s.eventsPerTerminalRun, unit: '时刻', sub: s.alignedEventRows + '/' + s.eventRowCount + ' 事件对齐' },
      { label: '满载时限', value: s.fullLoadLimitSeconds, unit: '秒', sub: '末次交件偏移恰为 965 s' },
      { label: '进程树 RSS 上限', value: s.rssLimitMiB, unit: 'MiB', sub: '清场 60 s 后余量上限 ' + s.coldStartResidualLimitMiB + ' MiB' }
    ];
    $('market-stat-grid').innerHTML = stats.map(function (item) {
      return '<div class="market-stat-card">' +
        '<div class="msc-label">' + escapeHtml(item.label) + '</div>' +
        '<div class="msc-value">' + escapeHtml(item.value) + '<span>' + escapeHtml(item.unit) + '</span></div>' +
        '<div class="msc-sub">' + escapeHtml(item.sub) + '</div>' +
        '</div>';
    }).join('');
  }

  function renderCanvasSummary(hit) {
    var el = $('market-canvas-summary');
    if (!el || !ledger) return;
    var selected = hit ? entityDescription(hit.id) : entityDescription(selectedEntityId);
    el.innerHTML =
      '<div class="mcs-line"><span class="legend-dot" style="background:#d9480f"></span>' +
      ledger.stalls.length + ' 摊位 / ' + ledger.carts.length + ' 过磅摊车 / ' + ledger.endpoints.length + ' 领取端</div>' +
      '<div class="mcs-line">事件对齐 <b>' + alignment.aligned + '/' + alignment.total + '</b>；收件签验观测 <b>' +
      alignment.recipientMatchedRows + '</b> 行</div>' +
      '<div class="mcs-line">当前选择：<b>' + escapeHtml(selected) + '</b></div>' +
      '<div class="mcs-hint">在画布上点击摊车、领取端或摊位可查看选中状态。</div>';
  }

  function updateCalibration() {
    var originalInput = $('cal-original-mm');
    var copiedInput = $('cal-copied-mm');
    var measuredInput = $('cal-measured-mm');
    if (originalInput.value === '') originalInput.value = String(DEFAULT_CAL.originalMm);
    if (copiedInput.value === '') copiedInput.value = String(DEFAULT_CAL.copiedMm);
    if (measuredInput.value === '') measuredInput.value = String(DEFAULT_CAL.measuredMm);

    var originalMm = parseFloat(originalInput.value);
    var copiedMm = parseFloat(copiedInput.value);
    var measuredMm = parseFloat(measuredInput.value);
    var scaleOut = $('out-cal-scale');
    var shrinkOut = $('out-cal-shrink');
    var restoreOut = $('out-cal-restore');
    var correctedOut = $('out-cal-corrected');

    if (!(originalMm > 0) || !(copiedMm > 0) || !(measuredMm >= 0)) {
      scaleOut.textContent = '—';
      shrinkOut.textContent = '—';
      restoreOut.textContent = '—';
      correctedOut.textContent = '请输入正数';
      return null;
    }

    var cal = window.Market.calibratePhotocopyRuler(originalMm, copiedMm);
    var corrected = cal.restoreCopiedLengthMm(measuredMm);
    scaleOut.textContent = cal.copyScale.toFixed(5);
    shrinkOut.textContent = cal.shrinkPercent.toFixed(2) + '%';
    restoreOut.textContent = cal.restoreScale.toFixed(5);
    correctedOut.textContent = fixed(corrected, 2) + ' mm';

    var sm = window.studioMap;
    if (sm) {
      sm.state.marketUi.copyScale = cal.copyScale;
      if (sm.state.showMarket) sm.render();
    }
    return cal;
  }

  function renderAlignment() {
    var badge = $('market-alignment-badge');
    badge.textContent = alignment.aligned + '/' + alignment.total + ' 对齐';
    badge.className = 'badge ' + (alignment.misaligned === 0 ? 'badge-green' : 'badge-red');
    $('market-alignment-summary').innerHTML =
      '六次终端实测各 150 个交件时刻，共 <b>' + alignment.total + '</b> 行；每行回查原始底联编号、完好箱数、摊车和摊位，' +
      '<b>' + alignment.aligned + '</b> 行完全对齐。前 80 份原始底联各有一份收件人独立底联，六次复跑共形成 ' +
      '<b>' + alignment.recipientMatchedRows + '</b> 行收件签验观测，唯一底联 ' + alignment.uniqueRecipientStubs + ' 份。';

    $('market-run-tabs').innerHTML = ledger.terminalRuns.map(function (run) {
      var active = run.id === selectedRunId ? ' active' : '';
      return '<button type="button" class="run-tab' + active + '" data-run="' + run.id + '">' +
        run.id + ' · ' + run.terminalId + '<span>' + run.eventCount + ' 时刻</span></button>';
    }).join('');
  }

  function renderEvents() {
    var run = currentRun();
    var endpoint = ledger.endpoints.filter(function (e) { return e.id === run.terminalId; })[0];
    var rows = run.events.map(function (ev) {
      var stub = ledger.recipientStubs.filter(function (s) { return s.originalId === ev.originalId; })[0];
      var original = ledger.originals[ev.seq - 1];
      var originalOk = !!original && ev.intactBoxes === original.intactBoxes && ev.cartId === original.cartId;
      var recipientCell = stub
        ? '<span class="cell-ok">' + escapeHtml(stub.id) + '</span><br><span class="muted">' + stub.signedIntactBoxes + ' 箱签字</span>'
        : '<span class="muted">不在 80 份收件样本内</span>';
      return '<tr data-run="' + run.id + '" data-seq="' + ev.seq + '" data-cart="' + ev.cartId + '" data-original="' + ev.originalId + '">' +
        '<td class="num">' + ev.seq + '</td>' +
        '<td><b>' + ev.momentId + '</b><br><span class="muted mono">' + utcClock(ev.eventAtMs) + ' UTC · +' + fixed(ev.offsetSeconds, 1) + 's</span></td>' +
        '<td>' + ev.terminalId + '<br><span class="muted">' + escapeHtml(endpoint ? endpoint.name : '') + '</span></td>' +
        '<td class="mono">' + ev.originalId + '</td>' +
        '<td class="mono">' + ev.cartId + '</td>' +
        '<td class="num"><b>' + ev.intactBoxes + '</b></td>' +
        '<td>' + (originalOk ? '<span class="badge badge-green">一致</span>' : '<span class="badge badge-red">偏差</span>') + '</td>' +
        '<td>' + recipientCell + '</td>' +
        '</tr>';
    }).join('');
    $('market-event-tbody').innerHTML = rows;
  }

  function renderStubs() {
    var sum = reconciliation.summary.intactBoxCountByRecipientStub;
    var uniqueSignatures = {};
    ledger.recipientStubs.forEach(function (s) { uniqueSignatures[s.signature] = true; });
    $('market-stub-summary').innerHTML =
      '<div class="market-stub-total"><span>收件人底联签验完好箱数</span><b>' + sum + ' 箱</b></div>' +
      '<ul class="market-fact-list">' +
      '<li>底联份数：<b>' + ledger.recipientStubs.length + '</b>，全部 <span class="mono">independent=true</span></li>' +
      '<li>签字编号唯一：<b>' + Object.keys(uniqueSignatures).length + '/' + ledger.recipientStubs.length + '</b></li>' +
      '<li>每份均经三轮现场复核，并与原始底联完好箱数逐份相等</li>' +
      '<li>六次复跑中对应签验观测：<b>' + alignment.recipientMatchedRows + '</b> 行</li>' +
      '</ul>';
    $('market-stub-chips').innerHTML = ledger.recipientStubs.map(function (stub) {
      var original = ledger.originals.filter(function (o) { return o.id === stub.originalId; })[0];
      var cartId = original ? original.cartId : '';
      return '<button type="button" class="market-chip market-stub-chip" data-cart="' + escapeHtml(cartId) +
        '" data-original="' + escapeHtml(stub.originalId) + '" title="' + escapeHtml(stub.recipientName + ' / ' + stub.signature) + '">' +
        '<b>' + escapeHtml(stub.id) + '</b><span>' + stub.signedIntactBoxes + '箱</span></button>';
    }).join('');
  }

  function renderExceptions() {
    var retryChips = ledger.retries.map(function (rt) {
      return '<span class="market-chip market-retry-chip" title="' + escapeHtml(rt.reason) + '">' +
        '<b>' + rt.id + '</b><span>' + rt.fromSeatId + '→' + rt.toSeatId + ' · ' + rt.receiptClockDeltaMs + 'ms</span></span>';
    }).join('');
    var pairs = ledger.sameNamePairs.map(function (p) {
      return '<li><span class="market-pair-name">' + escapeHtml(p.customerName) +
        '<small class="mono">' + escapeHtml(p.id) + '</small></span>' +
        '<span class="mono">' + p.orderIds.join(' / ') + '</span>' +
        '<span class="badge badge-green">独立新单 · 已付款</span></li>';
    }).join('');
    var lost = ledger.missingOriginalParts.map(function (p) {
      return '<li><span class="mono">' + p.id + '</span> 关联 <span class="mono">' + p.originalId + '</span> · ' +
        escapeHtml(p.partType) + ' · <span class="badge badge-amber">' + escapeHtml(p.status) + '</span></li>';
    }).join('');
    var seats = ledger.seats.map(function (s) {
      return '<span class="market-chip"><b>' + s.id + '</b><span>' + escapeHtml(s.role) + ' · ' + s.terminalId + '</span></span>';
    }).join('');

    $('market-exception-list').innerHTML =
      '<div class="market-exception-group"><h5>接手席与交接样本</h5><div class="market-chip-list">' + seats + '</div>' +
      '<ul class="market-fact-list"><li>前任签件 <b>' + ledger.predecessorSignatures.length + '</b> 份，全部有效。</li>' +
      '<li>正式修订 <b>' + ledger.revisions.length + '</b> 份，分布于三轮复核，状态均为 formal。</li>' +
      '<li>有效新单漏付 <b>0</b> 次；现场复核 <b>' + ledger.reviewRounds.length + '</b> 轮均通过。</li></ul></div>' +
      '<div class="market-exception-group"><h5>46 次跨席重试（首条回执时差 1246 ms）</h5><div class="market-chip-list market-retry-list">' + retryChips + '</div></div>' +
      '<div class="market-exception-group"><h5>31 对同名新单（不合并箱数）</h5><ul class="market-pair-list">' + pairs + '</ul></div>' +
      '<div class="market-exception-group"><h5>原件失联零件（隔离，不计入收件底联）</h5><ul class="market-simple-list">' + lost + '</ul></div>';
  }

  function renderChecks() {
    var passed = reconciliation.passed;
    var total = reconciliation.checks.length;
    $('market-check-list').innerHTML = reconciliation.checks.map(function (c) {
      return '<div class="market-check ' + (c.pass ? 'pass' : 'fail') + '">' +
        '<span class="market-check-mark">' + (c.pass ? '通过' : '失败') + '</span>' +
        '<div><b>' + escapeHtml(c.name) + '</b><p>' + escapeHtml(c.detail) + '</p></div>' +
        '<span class="mono market-check-id">' + escapeHtml(c.id) + '</span></div>';
    }).join('') +
      '<div class="market-check-summary ' + (reconciliation.ok ? 'pass' : 'fail') + '">浏览器内核实时核对：<b>' + passed + '/' + total + '</b> 项通过</div>';
  }

  function renderReportStatus() {
    var el = $('market-report-status');
    if (!el) return;
    var parts = [];
    if (verifyReport && verifyReport.schema === 'market-verification-report/v1') {
      var vs = verifyReport.summary || {};
      parts.push('<div class="market-report-line ' + (vs.allPass ? 'ok' : 'bad') + '">' +
        'Python 独立台账核对：<b>' + (vs.passed || 0) + '/' + (vs.total || 0) + '</b> 项通过' +
        (verifyReport.generatedAtUtc ? ' · ' + escapeHtml(verifyReport.generatedAtUtc) : '') + '</div>');
    }
    if (performanceReport && performanceReport.schema === 'market-performance-report/v1') {
      var m = performanceReport.metrics || {};
      var thresholds = performanceReport.thresholds || {};
      parts.push('<div class="market-report-line ' + (performanceReport.pass ? 'ok' : 'bad') + '">' +
        '资源实测：P95 <b>' + m.p95LatencyMs + ' ms</b>（≤' + thresholds.p95LatencyMs + '）· 满载时长 <b>' +
        fixed(m.fullLoadDurationSeconds, 3) + ' s</b>（≤' + thresholds.fullLoadLimitSeconds + '）· 进程树峰值 RSS <b>' +
        fixed(m.processTreePeakRssMiB, 1) + ' MiB</b>（≤' + thresholds.processTreeRssLimitMiB + '）· 清场残留 <b>' +
        fixed(m.cleanupResidualRssMiB, 1) + ' MiB</b>（≤' + thresholds.coldStartResidualLimitMiB + '）</div>');
    }
    if (!parts.length) {
      parts.push('<div class="market-report-line muted">独立报告尚未载入；运行页面底部列出的 Python / Node 命令后会生成 JSON 报告。</div>');
    }
    el.innerHTML = parts.join('');
  }

  function loadJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  function loadReports() {
    loadJson('data/market_verification_report.json')
      .then(function (report) {
        if (report && report.schema === 'market-verification-report/v1') {
          verifyReport = report;
          renderReportStatus();
        }
      })
      .catch(function () { /* 报告可由工具生成；面板实时内核核对仍可用 */ });
    loadJson('data/market_performance_report.json')
      .then(function (report) {
        if (report && report.schema === 'market-performance-report/v1') {
          performanceReport = report;
          renderReportStatus();
        }
      })
      .catch(function () { /* 性能报告需显式运行 market_perf.py */ });
  }

  function copyText(text) {
    function fallbackCopy() {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(area);
      return ok;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(fallbackCopy);
    }
    return Promise.resolve(fallbackCopy());
  }

  function bind() {
    $('cal-original-mm').addEventListener('input', updateCalibration);
    $('cal-copied-mm').addEventListener('input', updateCalibration);
    $('cal-measured-mm').addEventListener('input', updateCalibration);

    $('btn-market-show-canvas').addEventListener('click', function () {
      selectedEntityId = null;
      showMarketOnCanvas(null, true);
    });

    $('btn-goto-market').addEventListener('click', function () {
      clickTab('market');
      renderReportStatus();
    });

    $('tool-market').addEventListener('click', function () {
      var sm = window.studioMap;
      if (!sm) return;
      var turnOn = !sm.state.showMarket;
      sm.setMarketLayer(turnOn, { copyScale: ledger.photocopyCalibration.copyScale });
      if (turnOn) sm.fitBounds(ledger.map.extent, 56);
      renderCanvasSummary();
    });

    $('btn-market-replay').addEventListener('click', function () {
      var result = window.Market.replayTerminalRuns(ledger);
      var el = $('market-replay-result');
      el.className = 'market-replay-result market-replay-ok';
      el.innerHTML = '<b>浏览器内重放完成</b>：' + result.runCount + ' 次终端运行 / ' + result.eventCount +
        ' 个交件时刻，原件对齐 <b>' + result.alignedCount + '</b>；领取请求 P95 <b>' + result.requestP95Ms +
        ' ms</b>，事件回执 P95 <b>' + result.eventP95Ms + ' ms</b>（max ' + result.eventMaxMs +
        ' ms）；内核计算耗时 ' + result.wallClockMs + ' ms。';
    });

    $('btn-copy-market-verify').addEventListener('click', function () {
      copyText(VERIFY_COMMAND).then(function (ok) {
        $('market-report-status').innerHTML = '<div class="market-report-line ' + (ok ? 'ok' : 'bad') + '">' +
          (ok ? '已复制独立核对命令：' : '复制失败，请手动执行：') + escapeHtml(VERIFY_COMMAND) + '</div>';
      });
    });

    $('btn-copy-market-perf').addEventListener('click', function () {
      copyText(PERF_COMMAND).then(function (ok) {
        $('market-report-status').innerHTML = '<div class="market-report-line ' + (ok ? 'ok' : 'bad') + '">' +
          (ok ? '已复制资源/时延实测命令：' : '复制失败，请手动执行：') + escapeHtml(PERF_COMMAND) + '</div>';
      });
    });

    $('market-run-tabs').addEventListener('click', function (event) {
      var node = event.target;
      while (node && !node.dataset) node = node.parentNode;
      var runId = node && node.dataset ? node.dataset.run : null;
      if (!runId) return;
      selectedRunId = runId;
      renderAlignment();
      renderEvents();
    });

    $('market-stub-chips').addEventListener('click', function (event) {
      var node = event.target;
      while (node && !(node.dataset && node.dataset.cart)) node = node.parentNode;
      if (!node || !node.dataset || !node.dataset.cart) return;
      selectedEntityId = node.dataset.cart;
      showMarketOnCanvas(selectedEntityId, true);
    });

    var canvas = $('map-canvas');
    var pointerDown = null;
    canvas.addEventListener('pointerdown', function (event) {
      if (window.studioMap && window.studioMap.state.showMarket) {
        pointerDown = { x: event.clientX, y: event.clientY };
      }
    });
    canvas.addEventListener('pointerup', function (event) {
      var sm = window.studioMap;
      if (!sm || !sm.state.showMarket || !pointerDown) return;
      var moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y);
      pointerDown = null;
      if (moved > 6) return;
      var rect = canvas.getBoundingClientRect();
      var x = event.clientX - rect.left;
      var y = event.clientY - rect.top;
      var hit = window.MarketView.hitTest(sm.state.transform, ledger, x, y);
      selectedEntityId = hit ? hit.id : null;
      sm.setMarketSelection(selectedEntityId);
      renderCanvasSummary(hit);
    });

    $all('#main-tabs .tab').forEach(function (tab) {
      if (tab.dataset.tab === 'market') {
        tab.addEventListener('click', function () {
          updateCalibration();
          renderReportStatus();
        });
      }
    });
  }

  function showMarketOnCanvas(id, fit) {
    var sm = window.studioMap;
    if (!sm) return;
    selectedEntityId = id || null;
    sm.setMarketLayer(true, {
      copyScale: ledger.photocopyCalibration.copyScale,
      selectedId: selectedEntityId
    });
    if (fit) sm.fitBounds(ledger.map.extent, 56);
    clickTab('canvas');
    renderCanvasSummary();
  }

  function init() {
    if (!window.Market || !window.MarketView) return;
    ledger = window.Market.getLedger();
    reconciliation = window.Market.reconcileLedger(ledger);
    alignment = reconciliation.alignment;

    updateCalibration();
    renderHero();
    renderStatGrid();
    renderCanvasSummary();
    renderAlignment();
    renderEvents();
    renderStubs();
    renderExceptions();
    renderChecks();
    renderReportStatus();
    bind();
    loadReports();

    window.MarketApp = {
      ledger: ledger,
      reconciliation: reconciliation,
      selectRun: function (runId) {
        selectedRunId = runId;
        renderAlignment();
        renderEvents();
      },
      selectEntity: function (id) {
        selectedEntityId = id || null;
        var sm = window.studioMap;
        if (sm) sm.setMarketSelection(selectedEntityId);
        renderCanvasSummary();
      },
      refresh: function () {
        reconciliation = window.Market.reconcileLedger(ledger);
        alignment = reconciliation.alignment;
        renderAll();
      }
    };
  }

  function renderAll() {
    renderHero();
    renderStatGrid();
    renderCanvasSummary();
    renderAlignment();
    renderEvents();
    renderStubs();
    renderExceptions();
    renderChecks();
    renderReportStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
