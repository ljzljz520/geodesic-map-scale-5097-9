/*
 * node_smoke.cjs — 无浏览器环境下的图形入口冒烟回归：
 *   1) 用 Node 直接加载共享几何/分析内核，断言基准场景与核验结论的关键数值；
 *   2) 静态检查 index.html 中 app.js 引用的 ID 与脚本路径完整；
 *   3) 用最小 DOM/Canvas 桩在 vm 中按浏览器顺序加载全部脚本，
 *      触发 DOMContentLoaded、各页签、按钮、画布指针（平移/框选/拖尺）与图幅编辑器路径，
 *      任何运行时异常都会让本脚本以非零码退出。
 * 用法：node tools/node_smoke.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  PASS ' + name); }
  else { failures++; console.error('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
function approx(a, b, tol) { return Math.abs(a - b) <= (tol == null ? 0.5 : tol); }

/* ---------- 1. 内核数值断言 ---------- */
const MM = require(path.join(ROOT, 'assets', 'mapmath.js'));
const D = require(path.join(ROOT, 'assets', 'map_data.js'));
const G = require(path.join(ROOT, 'assets', 'geometry.js'));
const A = require(path.join(ROOT, 'assets', 'analysis.js'));
const Market = require(path.join(ROOT, 'assets', 'market.js'));
const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'app_measurements.json'), 'utf8'));
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'verification_report.json'), 'utf8'));
const marketLedger = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'market_ledger.json'), 'utf8'));
const marketKernel = Market.reconcileLedger(marketLedger);

console.log('[1] 共享内核与基准快照');
const canon = G.buildCanonicalMeasurements(D);
const snapById = {};
snapshot.canonicalScenarios.forEach(function (s) { snapById[s.id] = s; });
canon.canvasScenarios.concat(canon.sheetScenarios).forEach(function (s) {
  const snap = snapById[s.id];
  const jsM = s.measurement.groundDistanceM;
  const snapM = snap.measurement ? snap.measurement.groundDistanceM : snap.groundDistanceM;
  check(s.id + ' 端点地距与快照一致', !!snap && approx(jsM, snapM, 0.5),
    'js=' + jsM.toFixed(2) + ' snap=' + (snapM || 0).toFixed(2));
});
check('墨卡托画布场景 ≈ 803.06 km', approx(canon.canvasScenarios[0].measurement.groundDistanceM / 1000, 803.062, 0.01));
check('等距圆柱画布场景 ≈ 657.78 km', approx(canon.canvasScenarios[1].measurement.groundDistanceM / 1000, 657.775, 0.01));
check('兰伯特画布场景 ≈ 711.57 km', approx(canon.canvasScenarios[2].measurement.groundDistanceM / 1000, 711.574, 0.01));
check('常规拼版 ≈ 965.55 km', approx(canon.sheetScenarios[0].measurement.groundDistanceM / 1000, 965.547, 0.01));
check('挤压拼版 ≈ 1018.94 km', approx(canon.sheetScenarios[1].measurement.groundDistanceM / 1000, 1018.939, 0.01));
check('挤压使标尺北移超过 18°', canon.sheetScenarios[1].measurement.midpoint.lat - canon.sheetScenarios[0].measurement.midpoint.lat > 18);

console.log('[2] 刻线分配与轨迹核验');
const alloc = A.defaultAllocation(D);
const ev = A.evaluateAllocation(D, alloc);
check('默认分配恰好用满 30 格', ev.usedTicks === 30 && ev.budgetOk, 'used=' + ev.usedTicks);
const tracks = A.analyzeReturnTracks(D, alloc);
check('被误导者为徒步团返程', tracks.verdict.misledTrackId === D.hiddenTracks.filter(function (t) { return t.groupId === 'hiker'; })[0].id,
  tracks.verdict.misledTrackId);
const hikerRow = tracks.rows.filter(function (r) { return r.groupId === 'hiker'; })[0];
check('徒步团少估 > 5 km（实际约 8.8 km）', hikerRow.underestimateKm > 5, hikerRow.underestimateKm.toFixed(3));
const reco = A.recommendAllocation(D);
check('推荐分配总刻线 ≤ 30', reco.totalTicks <= D.tickBudget, 'total=' + reco.totalTicks);
check('推荐方案三组齐全', D.groups.every(function (g) { return reco.allocation[g.id]; }));
check('Python 报告 13/13 通过', report.summary.allPass && report.summary.passed === 13, JSON.stringify(report.summary));

console.log('[2b] 市集摊车过磅共享内核');
check('市集台账内核 26/26 通过', marketKernel.ok && marketKernel.passed === 26, marketKernel.passed + '/' + marketKernel.checks.length);
check('市集题面数量齐备', marketLedger.constants.originalStubCount === 623 &&
  marketLedger.constants.recipientStubCount === 80 && marketLedger.constants.pickupRequestCount === 2851 &&
  marketLedger.constants.terminalRunCount === 6 && marketLedger.constants.eventsPerTerminalRun === 150);
check('市集 900 事件全部对齐且 480 行收件观测', marketKernel.alignment.aligned === 900 &&
  marketKernel.alignment.recipientMatchedRows === 480, JSON.stringify(marketKernel.alignment));
check('收件底联签验合计 1065 箱且 P95=76 ms', marketKernel.summary.intactBoxCountByRecipientStub === 1065 &&
  marketKernel.summary.pickupP95Ms === 76, String(marketKernel.summary.intactBoxCountByRecipientStub));

/* ---------- 3. HTML/JS 接线静态检查 ---------- */
console.log('[3] DOM ID 与脚本路径接线');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const appjs = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
const htmlIds = {};
(html.match(/id="[^"]+"/g) || []).forEach(function (m) { htmlIds[m.slice(4, -1)] = true; });
const idRefs = {};
const reId = /#([A-Za-z0-9_-]+)/g;
let mm;
while ((mm = reId.exec(appjs)) !== null) { idRefs[mm[1]] = true; }
// 动态拼接的两个 seg 容器
['proj-seg', 'sheet-proj-seg'].forEach(function (id) { idRefs[id] = true; });
Object.keys(idRefs).forEach(function (id) {
  check('index.html 存在 #' + id, !!htmlIds[id]);
});
const srcs = (html.match(/<script src="([^"]+)"/g) || []).map(function (s) {
  return s.slice(s.indexOf('"') + 1, s.lastIndexOf('"'));
});
srcs.forEach(function (src) {
  check('脚本文件存在 ' + src, fs.existsSync(path.join(ROOT, src)));
});
const marketAppjs = fs.readFileSync(path.join(ROOT, 'assets', 'market_app.js'), 'utf8');
const marketIdRefs = {};
const reMarketId = /['(]#([A-Za-z0-9_-]+)/g;
let mmMarket;
while ((mmMarket = reMarketId.exec(marketAppjs)) !== null) { marketIdRefs[mmMarket[1]] = true; }
Object.keys(marketIdRefs).forEach(function (id) {
  check('market_app.js 引用的 #' + id + ' 在 index.html 存在', !!htmlIds[id]);
});
['tools/generate_market_ledger.cjs', 'tools/verify_market.cjs', 'tools/verify_market.py', 'tools/market_perf.py',
  'data/market_ledger.json', 'data/market_verification_report.json', 'data/market_performance_report.json'].forEach(function (f) {
  check('市集核对/性能文件存在 ' + f, fs.existsSync(path.join(ROOT, f)));
});
['entry.py', '启动图形入口.sh', 'tools/verify_distances.py', 'data/verification_report.json'].forEach(function (f) {
  check('入口/复算文件存在 ' + f, fs.existsSync(path.join(ROOT, f)));
});

/* ---------- 4. vm + DOM/Canvas 桩执行完整浏览器控制器 ---------- */
console.log('[4] 浏览器控制器运行时冒烟（vm + 桩 DOM）');

function makeCtx() {
  const target = {};
  const noop = function () {};
  return new Proxy(target, {
    get: function (t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'measureText') return function () { return { width: 120, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }; };
      return noop;
    },
    set: function (t, prop, val) { t[prop] = val; return true; }
  });
}

const elCache = {};
function makeEl(id) {
  const isInput = /^(sheet-frame-|sheet-bar-|cal-)/.test(id) && !/^out-/.test(id);
  const el = {
    id: id || '',
    tagName: isInput ? 'INPUT' : (/^out-/.test(id || '') ? 'OUTPUT' : 'DIV'),
    width: id === 'entry-preview' ? 960 : 300,
    height: id === 'entry-preview' ? 300 : 150,
    value: '', textContent: '', innerHTML: '', hidden: false,
    style: {}, dataset: {}, attrs: {},
    listeners: {},
    classList: {
      _set: new Set(),
      add: function () { Array.prototype.forEach.call(arguments, function (c) { this._set.add(c); }, this); },
      remove: function () { Array.prototype.forEach.call(arguments, function (c) { this._set.delete(c); }, this); },
      toggle: function (c, force) { var on = force === undefined ? !this._set.has(c) : !!force; if (on) this._set.add(c); else this._set.delete(c); return on; },
      contains: function (c) { return this._set.has(c); }
    },
    addEventListener: function (type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    removeEventListener: function () {},
    setAttribute: function (name, value) { this.attrs[name] = String(value); },
    getAttribute: function (name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    setPointerCapture: function () {}, releasePointerCapture: function () {},
    select: function () {}, focus: function () {},
    click: function () { (this.listeners.click || []).forEach(function (f) { f.call(el, { preventDefault: function () {} }); }); },
    getBoundingClientRect: function () { return { left: 0, top: 0, right: 1000, bottom: 720, width: 1000, height: 720, x: 0, y: 0 }; },
    clientWidth: 1000, clientHeight: 720,
    getContext: function () { return makeCtx(); },
    appendChild: function () {}, removeChild: function () {},
    querySelector: function () { return makeEl('child'); },
    querySelectorAll: function () { return []; },
    parentElement: { clientWidth: 1000, clientHeight: 720 }
  };
  return el;
}

const domReady = [];
const qsaCache = {};
const docStub = {
  body: { appendChild: function () {}, removeChild: function () {} },
  addEventListener: function (type, fn) { if (type === 'DOMContentLoaded') domReady.push(fn); },
  createElement: function (tag) { return makeEl('created-' + tag); },
  execCommand: function () { return true; },
  getElementById: function (id) { return elCache[id] || (elCache[id] = makeEl(id)); },
  querySelector: function (sel) {
    const m = /#([A-Za-z0-9_-]+)/.exec(sel || '');
    const id = m ? m[1] : 'anonymous';
    return elCache[id] || (elCache[id] = makeEl(id));
  },
  querySelectorAll: function (sel) {
    sel = sel || '';
    if (qsaCache[sel]) return qsaCache[sel];
    let out = [];
    if (sel.indexOf('main-tabs .tab') >= 0) {
      out = ['canvas', 'sheet', 'ticks', 'verify', 'market'].map(function (p) {
        const e = makeEl('tab-' + p); e.dataset.tab = p; return e;
      });
    } else if (sel === '.tab-panel') {
      out = ['canvas', 'sheet', 'ticks', 'verify', 'market'].map(function (p) {
        const e = makeEl('panel-' + p); e.dataset.panel = p; return e;
      });
    } else if (sel.indexOf('sheet-proj-seg') >= 0) {
      out = ['mercator', 'eqc', 'lcc'].map(function (p) {
        const e = makeEl('sheet-proj-' + p); e.dataset.proj = p; return e;
      });
    } else if (sel.indexOf('proj-seg') >= 0) {
      out = ['mercator', 'eqc', 'lcc'].map(function (p) {
        const e = makeEl('proj-' + p); e.dataset.proj = p; e.classList.add('active'); return e;
      });
    }
    qsaCache[sel] = out;
    return out;
  }
};

const sandbox = {
  console: console,
  setTimeout: setTimeout, clearTimeout: clearTimeout,
  requestAnimationFrame: function (fn) { return setTimeout(function () { fn(Date.now()); }, 0); },
  Promise: Promise, JSON: JSON, Math: Math, Date: Date, Array: Array, Object: Object, RegExp: RegExp, Error: Error,
  navigator: {},
  addEventListener: function () {},
  Blob: function (parts, opts) { this.parts = parts; this.opts = opts; },
  URL: { createObjectURL: function () { return 'blob:smoke'; }, revokeObjectURL: function () {} },
  document: docStub,
  fetch: function (url) {
    const urlText = String(url || '');
    let marketFile = '';
    if (urlText.indexOf('data/market_verification_report.json') >= 0) {
      marketFile = 'data/market_verification_report.json';
    } else if (urlText.indexOf('data/market_performance_report.json') >= 0) {
      marketFile = 'data/market_performance_report.json';
    }
    if (marketFile) {
      try {
        const marketReport = JSON.parse(fs.readFileSync(path.join(ROOT, marketFile), 'utf8'));
        return Promise.resolve({ ok: true, json: function () { return Promise.resolve(marketReport); } });
      } catch (e) { /* 落到基准报告桩 */ }
    }
    return Promise.resolve({ ok: true, json: function () { return Promise.resolve(report); } });
  }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);

const scripts = ['mapmath.js', 'map_data.js', 'geometry.js', 'analysis.js', 'mapview.js', 'sheet.js', 'app.js',
  'market_data.js', 'market.js', 'market_view.js', 'market_app.js'];
try {
  scripts.forEach(function (f) {
    const code = fs.readFileSync(path.join(ROOT, 'assets', f), 'utf8');
    vm.runInContext(code, sandbox, { filename: 'assets/' + f });
  });
  check(scripts.length + ' 个浏览器脚本在同一上下文加载无异常', true);
} catch (e) {
  check('浏览器脚本加载', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e));
  finish(1);
}

try {
  domReady.forEach(function (fn) { fn(); });
  check('DOMContentLoaded 初始化（入口预览/基准表/图幅/分配/核验/报告）无异常', true);
} catch (e) {
  check('DOMContentLoaded 初始化', false, e.stack);
  finish(1);
}

function pointerEvent(type, x, y, target) {
  const handlers = target.listeners[type] || [];
  handlers.forEach(function (fn) {
    fn({ clientX: x, clientY: y, pointerId: 1, preventDefault: function () {}, stopPropagation: function () {} });
  });
}

setTimeout(function () {
  try {
    // 打开工作台 → 构造 StudioMap 并首帧渲染
    elCache['btn-open-studio'].click();
    check('打开工作台并构造 StudioMap 无异常', !!elCache['map-canvas']);
    pointerEvent('pointerdown', 100, 650, elCache['map-canvas']); // 命中初始尺身
    pointerEvent('pointermove', 160, 660, elCache['map-canvas']);
    pointerEvent('pointerup', 160, 660, elCache['map-canvas']);
    check('尺身拖动（整体平移标尺）路径无异常', true);

    elCache['tool-mode-select'].click();
    pointerEvent('pointerdown', 120, 80, elCache['map-canvas']);
    pointerEvent('pointermove', 360, 620, elCache['map-canvas']);
    pointerEvent('pointerup', 360, 620, elCache['map-canvas']);
    check('框选绘制区域 → 反算地理包围盒 → 重新成图路径无异常',
      elCache['region-status'].innerHTML.indexOf('已框选') >= 0);

    // 投影分段按钮（桩 querySelectorAll 返回的按钮已绑定）
    const projBtns = docStub.querySelectorAll('#proj-seg button');
    projBtns[1].click(); // eqc
    check('画布切换等距圆柱投影并重算读数无异常', elCache['live-distance'].textContent.indexOf('km') >= 0);

    // 页签：图幅 → 预设 → 投影
    const tabs = docStub.querySelectorAll('#main-tabs .tab');
    tabs[1].click();
    elCache['sheet-preset-squeezed'].click();
    check('图幅挤压预设刷新面板无异常', elCache['sheet-distance'].textContent.indexOf('km') >= 0);
    docStub.querySelectorAll('#sheet-proj-seg button')[2].click(); // lcc
    check('图幅切换兰伯特投影无异常', elCache['sheet-checks'].innerHTML.length > 0);
    elCache['sheet-preset-normal'].click();

    // 刻线页：应用推荐 / 恢复默认 / 重新核验
    tabs[2].click();
    elCache['btn-apply-reco'].click();
    check('应用平衡分配并重建卡片无异常', elCache['group-cards'].innerHTML.indexOf('group-card') >= 0);
    elCache['btn-reset-alloc'].click();
    check('恢复默认分配无异常', elCache['budget-used-text'].textContent.indexOf('30') >= 0);
    elCache['btn-recheck-tracks'].click();
    check('跳转核验页并渲染结论无异常', elCache['verdict-title'].textContent.indexOf('徒步') >= 0);

    // 核验页：显露轨迹 → 回到画布；导出快照；复制命令
    elCache['btn-reveal-tracks'].click();
    check('显露实走轨迹并定位故事区无异常', true);

    // 画布其余路径：滚轮锚点缩放、缩放按钮、定位、全幅、轨迹开关、侧栏选取、返回入口再进入
    pointerEvent('wheel', 500, 360, elCache['map-canvas']);
    elCache['tool-zoom-in'].click();
    elCache['tool-zoom-out'].click();
    elCache['tool-locate-story'].click();
    elCache['tool-fit-coast'].click();
    elCache['btn-full-coast'].click();
    elCache['tool-tracks'].click();
    check('轨迹开关可关闭已显露轨迹', elCache['tool-tracks'].classList.contains('active') === false);
    elCache['btn-select-region'].click();
    elCache['btn-hide-tracks'].click();
    elCache['btn-goto-canvas'].click();
    elCache['btn-verify-entry'].click();
    elCache['btn-copy-cmd'].click();
    elCache['btn-back-entry'].click();
    check('返回入口并重绘预览无异常', elCache['entry-screen'].hidden === false);
    elCache['btn-open-studio'].click();
    check('再次打开工作台复用控制器无异常', elCache['studio'].hidden === false);

    elCache['btn-export-snapshot'].click();
    check('导出测量快照（Blob 路径）无异常', true);
    elCache['btn-copy-verify'].click();
    check('复制复算命令的降级路径无异常', true);

    console.log('[4b] 市集面板、校准、复跑与画布命中');
    check('VM 暴露 Market/MarketView/MarketApp', !!sandbox.Market && !!sandbox.MarketView && !!sandbox.MarketApp);
    check('市场 Hero 汇总收件签验 1065 箱', elCache['market-intact-boxes'].textContent.replace(/,/g, '').indexOf('1065') >= 0,
      elCache['market-intact-boxes'].textContent);
    check('市场统计网格渲染 10 张卡片', (elCache['market-stat-grid'].innerHTML.match(/market-stat-card/g) || []).length === 10);
    check('市场实时核对清单渲染 26 项', (elCache['market-check-list'].innerHTML.match(/class="market-check /g) || []).length === 26);
    check('RUN-01 事件表渲染 150 行', (elCache['market-event-tbody'].innerHTML.match(/<tr /g) || []).length === 150);
    check('六个运行页签均已渲染', (elCache['market-run-tabs'].innerHTML.match(/class="run-tab/g) || []).length === 6);
    check('80 个收件底联芯片均已渲染', (elCache['market-stub-chips'].innerHTML.match(/market-stub-chip/g) || []).length === 80);
    check('31 对同名新单与 7 件失联零件已渲染',
      elCache['market-exception-list'].innerHTML.indexOf('PAIR-NAME-31') >= 0 &&
      elCache['market-exception-list'].innerHTML.indexOf('PART-LOST-07') >= 0);
    check('复印校准默认值输出 0.94800/5.20%/1.05485/105.49',
      elCache['out-cal-scale'].textContent === '0.94800' &&
      elCache['out-cal-shrink'].textContent === '5.20%' &&
      elCache['out-cal-restore'].textContent === '1.05485' &&
      elCache['out-cal-corrected'].textContent === '105.49 mm',
      [elCache['out-cal-scale'].textContent, elCache['out-cal-shrink'].textContent,
        elCache['out-cal-restore'].textContent, elCache['out-cal-corrected'].textContent].join(' | '));
    elCache['cal-measured-mm'].value = '200';
    (elCache['cal-measured-mm'].listeners.input || []).forEach(function (fn) { fn(); });
    check('校准输入联动：复印稿 200mm 还原为 210.97mm', elCache['out-cal-corrected'].textContent.indexOf('210.97') >= 0,
      elCache['out-cal-corrected'].textContent);

    const marketReportHtml = elCache['market-report-status'].innerHTML;
    check('Python 市场核对报告载入面板', marketReportHtml.indexOf('Python 独立台账核对') >= 0, marketReportHtml.slice(0, 240));
    check('市场性能报告载入面板', marketReportHtml.indexOf('资源实测') >= 0, marketReportHtml.slice(0, 400));

    tabs[4].click();
    check('第五个 market 页签可切换', tabs[4].classList.contains('active') && tabs[4].dataset.tab === 'market');
    elCache['btn-goto-market'].click();
    check('画布侧“进入市集台账核对”按钮无异常', true);

    elCache['btn-market-show-canvas'].click();
    const sm = sandbox.studioMap;
    check('市集图层开启、按钮激活且图例显示',
      !!sm && sm.state.showMarket === true &&
      elCache['tool-market'].classList.contains('active') &&
      elCache['legend-market'].hidden === false &&
      elCache['legend-market-endpoint'].hidden === false);

    elCache['btn-market-replay'].click();
    check('浏览器内 6×150 重放结果渲染',
      elCache['market-replay-result'].innerHTML.indexOf('900') >= 0 &&
      elCache['market-replay-result'].innerHTML.indexOf('P95') >= 0,
      elCache['market-replay-result'].textContent.slice(0, 180));

    const vmCart = sandbox.Market.getLedger().carts[0];
    const cartPoint = sandbox.Geometry.geoToScreen(sm.state.transform, vmCart.lon, vmCart.lat);
    pointerEvent('pointerdown', cartPoint[0], cartPoint[1], elCache['map-canvas']);
    pointerEvent('pointerup', cartPoint[0], cartPoint[1], elCache['map-canvas']);
    check('画布点击命中并选中 CART-01', sm.state.marketUi.selectedId === 'CART-01',
      'point=' + JSON.stringify(cartPoint) + ' selected=' + sm.state.marketUi.selectedId);

    sandbox.MarketApp.selectRun('RUN-03');
    check('MarketApp.selectRun 切换到 RUN-03 的 150 行',
      elCache['market-event-tbody'].innerHTML.indexOf('data-run="RUN-03"') >= 0 &&
      (elCache['market-event-tbody'].innerHTML.match(/<tr /g) || []).length === 150);
    elCache['market-run-tabs'].listeners.click[0]({ target: { dataset: { run: 'RUN-02' } } });
    check('运行页签事件委托可切回 RUN-02', elCache['market-event-tbody'].innerHTML.indexOf('data-run="RUN-02"') >= 0);

    elCache['btn-copy-market-verify'].click();
    elCache['btn-copy-market-perf'].click();
    check('市集复制命令的剪贴板降级路径无异常', true);

    elCache['tool-market'].click();
    check('市集图层可关闭并隐藏两组图例',
      sm.state.showMarket === false &&
      elCache['tool-market'].classList.contains('active') === false &&
      elCache['legend-market'].hidden === true &&
      elCache['legend-market-endpoint'].hidden === true);

    // 等微任务把 fetch 报告灌进面板
    setTimeout(function () {
      check('报告加载后状态面板渲染', elCache['report-status'].innerHTML.indexOf('独立复算一致') >= 0);
      check('入口复算行渲染', elCache['entry-verify-line'].innerHTML.indexOf('13') >= 0);
      check('市集复制命令反馈包含性能命令', elCache['market-report-status'].innerHTML.indexOf('market_perf.py') >= 0,
        elCache['market-report-status'].textContent.slice(0, 240));
      finish(failures ? 1 : 0);
    }, 30);
  } catch (e) {
    check('交互驱动冒烟', false, e && e.stack ? e.stack.split('\n').slice(0, 6).join(' | ') : String(e));
    finish(1);
  }
}, 30);

function finish(code) {
  console.log('\n' + (failures === 0 ? 'SMOKE PASS：全部检查通过' : 'SMOKE FAIL：' + failures + ' 项失败'));
  process.exit(code);
}
