/*
 * app.js — 工作台 UI 控制器：入口屏、制图画布交互、图幅面板、刻线分配、轨迹核验、复算报告。
 * 几何/分析全部调用 mapmath / geometry / analysis / mapview / sheet 提供的同一套内核。
 */
(function () {
  'use strict';
  var D = window.MAP_DATA;
  var MM = window.MapMath;
  var G = window.Geometry;
  var A = window.Analysis;
  var R = window.MapRenderer;

  var $ = function (s, root) { return (root || document).querySelector(s); };
  var $$ = function (s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); };

  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制：' + text); },
        function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('已复制：' + text); } catch (e) { toast('复制失败，请手动选择'); }
    document.body.removeChild(ta);
  }

  var VERIFY_CMD = 'python3 -I tools/verify_distances.py';
  var report = null;
  var canon = G.buildCanonicalMeasurements(D);
  var alloc = A.defaultAllocation(D);
  var studioMap = null;
  var sheetEditor = null;
  var currentTab = 'canvas';

  /* ================= 入口预览 ================= */
  function drawEntryPreview() {
    var cv = $('#entry-preview');
    var ctx = cv.getContext('2d');
    var w = cv.width, h = cv.height;
    var t = G.fitTransform('mercator', D.coastExtent, w, h, 26);
    R.drawMapLayers(ctx, D, t, { x: 0, y: 0, w: w, h: h }, { showTracks: false });
    var r = { x1: w / 2 - 130, y1: h - 34, x2: w / 2 + 130, y2: h - 34 };
    R.drawRuler(ctx, t, r, {});
  }

  function renderEntryVerifyLine() {
    var el = $('#entry-verify-line');
    if (report && report.summary.allPass) {
      el.innerHTML = '<span class="badge badge-green">独立复算通过</span> ' +
        'Python 独立投影 + Vincenty 复算 <b>' + report.summary.passed + ' 项全部通过</b>，' +
        '报告：<span class="mono">data/verification_report.json</span>';
    } else if (report) {
      el.innerHTML = '<span class="badge badge-red">复算存在不一致</span> 请运行 <span class="mono">' + VERIFY_CMD + '</span> 查看。';
    }
  }

  function loadReport() {
    fetch('data/verification_report.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        report = j;
        renderEntryVerifyLine();
        renderReportStatus();
      })
      .catch(function () { renderReportStatus(); });
  }

  function renderReportStatus() {
    var el = $('#report-status');
    if (!el) return;
    if (report && report.summary.allPass) {
      el.innerHTML = '<div class="check-line"><span class="check-icon ok">✓</span><div>' +
        '<b>独立复算一致</b>：Python 重放全部基准场景并独立计算 Vincenty 端点地距，' +
        report.summary.passed + ' 项检查全部通过（容差 0.5 m）。</div></div>';
    } else if (report) {
      el.innerHTML = '<div class="check-line"><span class="check-icon bad">!</span><div>复算报告存在失败项，请运行 ' + VERIFY_CMD + '</div></div>';
    } else {
      el.innerHTML = '<div class="check-line"><span class="check-icon warn">!</span><div>未加载到复算报告。请在项目根目录运行 <span class="mono">' + VERIFY_CMD + '</span>，或用 <span class="mono">python3 entry.py</span> 启动后刷新。</div></div>';
    }
  }

  /* ================= 基准场景表 ================= */
  function renderCanonTable() {
    var tb = $('#canon-tbody');
    var rows = canon.canvasScenarios.concat(canon.sheetScenarios);
    tb.innerHTML = rows.map(function (s) {
      var dist = (s.measurement ? s.measurement.groundDistanceM : s.groundDistanceM) / 1000;
      return '<tr class="clickable" data-id="' + s.id + '" title="点击载入对应视图">' +
        '<td class="sid">' + s.title + '</td>' +
        '<td class="num">' + dist.toFixed(2) + ' km</td></tr>';
    }).join('');
    $$('#canon-tbody tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        var id = tr.dataset.id;
        if (id.indexOf('sheet_') === 0) {
          switchTab('sheet');
          sheetEditor.applyPreset(id.replace('sheet_', ''));
          toast('已载入图幅基准状态：' + (id === 'sheet_normal' ? '常规拼版' : '版心挤压后'));
        } else if (id.indexOf('canvas_') === 0 && studioMap) {
          switchTab('canvas');
          setCanvasProjection(id.replace('canvas_', ''));
          toast('已切换到 ' + MM.getProjection(id.replace('canvas_', '')).name + '（实时画幅）');
        }
      });
    });
  }

  /* ================= 页签与入口 ================= */
  function switchTab(name) {
    currentTab = name;
    $$('#main-tabs .tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === name); });
    $$('.tab-panel').forEach(function (p) {
      var on = p.dataset.panel === name;
      p.classList.toggle('active', on);
      p.hidden = !on;
    });
    if (name === 'canvas' && studioMap) requestAnimationFrame(function () { studioMap.resize(); });
    if (name === 'sheet' && sheetEditor) { sheetEditor.render(); refreshSheetPanel(); }
    if (name === 'ticks') renderAllocation();
    if (name === 'verify') renderVerify();
  }

  function openStudio() {
    $('#entry-screen').hidden = true;
    $('#studio').hidden = false;
    if (!studioMap) studioMap = new StudioMap($('#map-canvas'));
    window.studioMap = studioMap;
    requestAnimationFrame(function () { studioMap.resize(); studioMap.render(); });
  }

  /* ================= 主制图画布控制器 ================= */
  function StudioMap(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    var w = canvas.parentElement.clientWidth || 900;
    var h = canvas.parentElement.clientHeight || 640;
    this.state = {
      projection: 'mercator', w: w, h: h, dpr: 1,
      transform: G.fitTransform('mercator', D.coastExtent, w, h, 44),
      mode: 'pan', region: null, dragRect: null,
      ruler: { x1: 28, y1: h - 70, x2: 204, y2: h - 70 },
      hoverRuler: null, dragRuler: null,
      panStart: null, selectStart: null, rulerDragStart: null,
      showTracks: false, cursor: null, lastMeasurement: null,
      showMarket: false,
      marketUi: { selectedId: null, copyScale: null, labels: true, fullLoad: true }
    };
    this._bind();
    this.resize();
  }

  StudioMap.prototype._pos = function (e) {
    var rect = this.cv.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  StudioMap.prototype._bind = function () {
    var self = this, s = this.state;
    this.cv.addEventListener('pointerdown', function (e) {
      var p = self._pos(e);
      self.cv.setPointerCapture(e.pointerId);
      var hit = R.hitRuler(s.ruler, p.x, p.y);
      if (hit) {
        s.dragRuler = hit;
        s.rulerDragStart = { x: p.x, y: p.y, ruler: JSON.parse(JSON.stringify(s.ruler)) };
        return;
      }
      if (s.mode === 'select') {
        s.selectStart = p;
        s.dragRect = { x: p.x, y: p.y, w: 0, h: 0 };
      } else {
        s.panStart = { x: p.x, y: p.y, t: Object.assign({}, s.transform) };
      }
    });

    this.cv.addEventListener('pointermove', function (e) {
      var p = self._pos(e);
      s.cursor = p;
      if (s.dragRuler) {
        var st = s.rulerDragStart;
        if (s.dragRuler === 'ep1') { s.ruler.x1 = p.x; s.ruler.y1 = p.y; }
        else if (s.dragRuler === 'ep2') { s.ruler.x2 = p.x; s.ruler.y2 = p.y; }
        else {
          s.ruler.x1 = st.ruler.x1 + (p.x - st.x);
          s.ruler.y1 = st.ruler.y1 + (p.y - st.y);
          s.ruler.x2 = st.ruler.x2 + (p.x - st.x);
          s.ruler.y2 = st.ruler.y2 + (p.y - st.y);
        }
        self.render();
        return;
      }
      if (s.panStart) {
        s.transform = G.panTransform(s.panStart.t, p.x - s.panStart.x, p.y - s.panStart.y);
        self.render();
        return;
      }
      if (s.selectStart) {
        var a = s.selectStart;
        s.dragRect = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) };
        self.render();
        return;
      }
      var hit = R.hitRuler(s.ruler, p.x, p.y);
      if (hit !== s.hoverRuler) { s.hoverRuler = hit; self.cv.classList.toggle('ruler-hover', hit === 'body'); self.cv.classList.toggle('ruler-handle', hit && hit !== 'body'); self.render(); }
      self.updateHud();
    });

    function endPointer(e) {
      if (s.dragRuler) { s.dragRuler = null; s.rulerDragStart = null; self.render(); return; }
      if (s.selectStart) {
        var r = s.dragRect;
        if (r && r.w > 12 && r.h > 12) {
          s.region = G.selectionGeoBounds(s.transform, r);
          s.dragRect = null;
          s.transform = G.fitTransform(s.projection, s.region, s.w, s.h, 44);
          var spanLat = s.region.latMax - s.region.latMin;
          toast('绘制区域已确定：纬度跨度 ' + spanLat.toFixed(2) + '°，已按区域重新成图');
          syncRegionPanel();
        } else { s.dragRect = null; }
        s.selectStart = null;
        self.render();
        return;
      }
      if (s.panStart) { s.panStart = null; syncRegionPanel(); }
    }
    this.cv.addEventListener('pointerup', endPointer);
    this.cv.addEventListener('pointercancel', endPointer);

    this.cv.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = self._pos(e);
      var factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      s.transform = G.zoomAt(s.transform, factor, p.x, p.y);
      self.render();
    }, { passive: false });

    window.addEventListener('resize', function () { if (!$('#studio').hidden) self.resize(); });
  };

  StudioMap.prototype.resize = function () {
    var stage = $('#canvas-stage');
    var w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    this.state.w = w; this.state.h = h;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  };

  StudioMap.prototype.render = function () {
    var m = R.drawScene(this.ctx, D, this.state);
    if (this.state.showMarket && window.Market && window.MarketView) {
      window.MarketView.drawOverlay(this.ctx, this.state.transform, window.Market.getLedger(), this.state.marketUi);
    }
    this.state.lastMeasurement = m;
    updateLiveReadout(m);
    this.positionChip(m);
    this.updateHud();
  };

  StudioMap.prototype.positionChip = function (m) {
    var chip = $('#ruler-chip');
    var r = this.state.ruler, w = this.state.w, h = this.state.h;
    var mx = (r.x1 + r.x2) / 2, my = (r.y1 + r.y2) / 2;
    var x = Math.max(120, Math.min(w - 120, mx));
    var above = my > 150;
    chip.style.left = x + 'px';
    chip.style.top = (above ? my - 16 : my + 22) + 'px';
    chip.style.transform = above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)';
    $('#chip-value').textContent = MM.formatKm(m.groundDistanceM, 3);
    $('#chip-sub').textContent = 'P1 ' + MM.formatCoord(m.endpoint1.lon, m.endpoint1.lat) +
      '  →  P2 ' + MM.formatCoord(m.endpoint2.lon, m.endpoint2.lat);
  };

  StudioMap.prototype.updateHud = function () {
    var s = this.state, hud = $('#canvas-hud');
    var proj = MM.getProjection(s.projection);
    var cur = s.cursor ? G.screenToGeo(s.transform, s.cursor.x, s.cursor.y) : null;
    var sf = null;
    if (cur) sf = proj.scaleFactor(cur[0], cur[1]);
    hud.innerHTML =
      '<b>投影</b> ' + proj.name + '（' + proj.short + '）　<b>k</b> ' + s.transform.k.toExponential(2) + ' px/m<br>' +
      '<b>光标</b> ' + (cur ? MM.formatCoord(cur[0], cur[1]) : '—') +
      (sf ? '　<b>局部比例系数</b> ' + (typeof sf === 'number' ? sf.toFixed(3) : sf.k.toFixed(3)) : '') + '<br>' +
      '<b>视图</b> ' + (s.region ? '已选绘制区域' : '跨纬度海岸全幅') + '　·　滚轮缩放 / 拖动平移';
  };

  StudioMap.prototype.setProjection = function (pid) {
    this.state.projection = pid;
    var bounds = this.state.region || D.coastExtent;
    this.state.transform = G.fitTransform(pid, bounds, this.state.w, this.state.h, 44);
    syncProjectionSeg('proj-seg', pid);
    this.render();
    toast('已切换投影：' + MM.getProjection(pid).name + '；同一刻尺端点地距已重算');
  };

  StudioMap.prototype.zoomBy = function (f) {
    var s = this.state;
    s.transform = G.zoomAt(s.transform, f, s.w / 2, s.h / 2);
    this.render();
  };

  StudioMap.prototype.fitBounds = function (bounds, pad) {
    var s = this.state;
    s.transform = G.fitTransform(s.projection, bounds, s.w, s.h, pad || 44);
    this.render();
  };

  StudioMap.prototype.setMode = function (mode) {
    this.state.mode = mode;
    $('#tool-mode-pan').classList.toggle('active', mode === 'pan');
    $('#tool-mode-select').classList.toggle('active', mode === 'select');
    this.cv.classList.toggle('select-mode', mode === 'select');
  };

  StudioMap.prototype.setTracks = function (on, locate) {
    this.state.showTracks = on;
    $('#tool-tracks').classList.toggle('active', on);
    $('#tool-tracks').textContent = on ? '隐藏实走轨迹' : '显露实走轨迹';
    $('#legend-tracks').hidden = !on;
    if (on && locate) this.fitBounds(D.storyExtent, 26);
    else this.render();
  };

  StudioMap.prototype.setMarketLayer = function (on, uiPatch) {
    this.state.showMarket = !!on;
    if (uiPatch) {
      Object.keys(uiPatch).forEach(function (key) { this.state.marketUi[key] = uiPatch[key]; }, this);
    }
    var btn = $('#tool-market');
    if (btn) {
      btn.classList.toggle('active', !!on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var legend = $('#legend-market');
    if (legend) legend.hidden = !on;
    var endpointLegend = $('#legend-market-endpoint');
    if (endpointLegend) endpointLegend.hidden = !on;
    this.render();
  };

  StudioMap.prototype.setMarketSelection = function (id) {
    this.state.marketUi.selectedId = id || null;
    this.render();
  };

  /* ================= 画布侧栏读数 ================= */
  function updateLiveReadout(m) {
    if (!m) return;
    $('#live-distance').textContent = MM.formatKm(m.groundDistanceM, 3);
    var sf = m.scaleFactor;
    var sfText = typeof sf === 'number' ? sf.toFixed(3) : 'x=' + sf.kx.toFixed(3) + ' / y=' + sf.ky.toFixed(3);
    $('#live-meta').innerHTML =
      '刻尺画面长度 ' + m.screenLengthPx.toFixed(1) + ' px<br>' +
      'P1 ' + MM.formatCoord(m.endpoint1.lon, m.endpoint1.lat) + '<br>' +
      'P2 ' + MM.formatCoord(m.endpoint2.lon, m.endpoint2.lat) + '<br>' +
      '中点 ' + m.midpoint.lat.toFixed(3) + '°N　畸变系数 ' + sfText;
  }

  function syncRegionPanel() {
    if (!studioMap) return;
    var r = studioMap.state.region;
    if (r) {
      $('#region-status').innerHTML = '<span class="badge badge-amber">已框选绘制区域</span>';
      $('#region-lon').textContent = r.lonMin.toFixed(4) + '°E – ' + r.lonMax.toFixed(4) + '°E';
      $('#region-lat').textContent = r.latMin.toFixed(4) + '°N – ' + r.latMax.toFixed(4) + '°N';
      var span = r.latMax - r.latMin;
      $('#region-span').textContent = span.toFixed(2) + '° ≈ ' + (span * 111.32).toFixed(0) + ' km（子午方向）';
    } else {
      $('#region-status').textContent = '未选取（当前为海岸全幅视图）';
      $('#region-lon').textContent = D.coastExtent.lonMin.toFixed(2) + '°E – ' + D.coastExtent.lonMax.toFixed(2) + '°E';
      $('#region-lat').textContent = D.coastExtent.latMin.toFixed(2) + '°N – ' + D.coastExtent.latMax.toFixed(2) + '°N';
      $('#region-span').textContent = '23.20° ≈ 2575 km';
    }
  }

  function syncProjectionSeg(segId, pid) {
    $$('#' + segId + ' button').forEach(function (b) { b.classList.toggle('active', b.dataset.proj === pid); });
  }

  /* ================= 图幅编辑器面板 ================= */
  function initSheet() {
    sheetEditor = new window.SheetEditor($('#sheet-canvas'), D);
    sheetEditor.onChange = refreshSheetPanel;

    $$('#sheet-proj-seg button').forEach(function (b) {
      b.addEventListener('click', function () {
        sheetEditor.setProjection(b.dataset.proj);
        syncProjectionSeg('sheet-proj-seg', b.dataset.proj);
        refreshSheetPanel();
      });
    });
    $('#sheet-preset-normal').addEventListener('click', function () {
      sheetEditor.applyPreset('normal'); syncSheetControls(); refreshSheetPanel();
      toast('已载入常规拼版：标尺位于南部低畸变带');
    });
    $('#sheet-preset-squeezed').addEventListener('click', function () {
      sheetEditor.applyPreset('squeezed'); syncSheetControls(); refreshSheetPanel();
      toast('版心已挤压，标尺随拼版移至 42°N 附近高畸变位置');
    });

    bindRange('sheet-frame-w', function (v) { sheetEditor.setFrameField('w', v); }, 'out-frame-w');
    bindRange('sheet-frame-h', function (v) { sheetEditor.setFrameField('h', v); }, 'out-frame-h');
    bindRange('sheet-frame-x', function (v) { sheetEditor.setFrameField('x', v); }, 'out-frame-x');
    bindRange('sheet-frame-y', function (v) { sheetEditor.setFrameField('y', v); }, 'out-frame-y');
    bindRange('sheet-bar-x', function (v) { sheetEditor.setBarField('x', v); }, 'out-bar-x');
    bindRange('sheet-bar-y', function (v) { sheetEditor.setBarField('y', v); }, 'out-bar-y');
    bindRange('sheet-bar-len', function (v) { sheetEditor.setBarField('len', v); }, 'out-bar-len');

    syncSheetControls();
    refreshSheetPanel();
  }

  function bindRange(inputId, fn, outId) {
    var input = $('#' + inputId), out = $('#' + outId);
    input.addEventListener('input', function () {
      var v = parseInt(input.value, 10);
      out.textContent = v;
      fn(v);
      refreshSheetPanel();
    });
  }

  function syncSheetControls() {
    var f = sheetEditor.frame, b = sheetEditor.bar;
    setRange('sheet-frame-w', f.w); setRange('out-frame-w', f.w);
    setRange('sheet-frame-h', f.h); setRange('out-frame-h', f.h);
    setRange('sheet-frame-x', f.x); setRange('out-frame-x', f.x);
    setRange('sheet-frame-y', f.y); setRange('out-frame-y', f.y);
    setRange('sheet-bar-x', b.x); setRange('out-bar-x', b.x);
    setRange('sheet-bar-y', b.y); setRange('out-bar-y', b.y);
    setRange('sheet-bar-len', b.len); setRange('out-bar-len', b.len);
    syncProjectionSeg('sheet-proj-seg', sheetEditor.projection);
    $('#sheet-proj-desc').textContent = MM.getProjection(sheetEditor.projection).description;
  }
  function setRange(id, v) { var el = $('#' + id); if (el && el.tagName === 'INPUT') el.value = v; else if (el) el.textContent = v; }

  function refreshSheetPanel() {
    if (!sheetEditor) return;
    var m = sheetEditor.measurement();
    $('#sheet-distance').textContent = MM.formatKm(m.groundDistanceM, 3);
    var sf = m.scaleFactor;
    var sfText = typeof sf === 'number' ? sf.toFixed(3) : 'x=' + sf.kx.toFixed(3);
    $('#sheet-meta').innerHTML =
      'P1 ' + MM.formatCoord(m.endpoint1.lon, m.endpoint1.lat) + '<br>' +
      'P2 ' + MM.formatCoord(m.endpoint2.lon, m.endpoint2.lat) + '<br>' +
      '中点 ' + m.midpoint.lat.toFixed(2) + '°N · 尺长 ' + m.screenLengthPx.toFixed(0) + ' px · 畸变系数 ' + sfText;

    var bc = { x: sheetEditor.bar.x + sheetEditor.bar.len / 2, y: sheetEditor.bar.y };
    var inside = G.pointInRect(bc.x, bc.y, sheetEditor.frame);
    var midLat = m.midpoint.lat;
    var kNum = typeof sf === 'number' ? sf : sf.k;
    var checks = [];
    checks.push(inside
      ? { ok: true, text: '标尺中心位于版心内，端点按当前投影变换反算。' }
      : { ok: false, text: '标尺中心在版心外，端点地距为投影外推读数，成图前应移回版心。' });
    var level = kNum < 1.15 ? { cls: 'ok', text: '当前位置畸变较低（比例系数 ' + kNum.toFixed(3) + '）。' }
      : kNum < 1.3 ? { cls: 'warn', text: '当前位置已有明显畸变（比例系数 ' + kNum.toFixed(3) + '，中点 ' + midLat.toFixed(1) + '°N）。' }
      : { cls: 'bad', text: '标尺位于高畸变区（比例系数 ' + kNum.toFixed(3) + '，中点 ' + midLat.toFixed(1) + '°N），同一刻尺的地面长度已显著变化。' };
    checks.push(level);

    if (report && report.summary.allPass && sheetEditor.preset !== 'custom') {
      var key = sheetEditor.preset;
      var py = report.independentRecompute.sheetDistancesKm[key];
      var js = canon.sheetScenarios.filter(function (s) { return s.id === 'sheet_' + key; })[0].measurement.groundDistanceM / 1000;
      checks.push(Math.abs(py - js) < 0.001
        ? { ok: true, text: '与 Python 独立复算的「' + (key === 'normal' ? '常规拼版' : '版心挤压') + '」结果一致：' + py.toFixed(2) + ' km。' }
        : { ok: false, text: '与独立复算不一致：Python ' + py.toFixed(2) + ' / 程序 ' + js.toFixed(2) + ' km。' });
    } else {
      checks.push({ cls: 'warn', text: '自定义布局未对应固定基准；可点击「常规拼版 / 版心挤压」对照已复算的基准值。' });
    }
    $('#sheet-checks').innerHTML = checks.map(function (c) {
      var cls = c.ok === true ? 'ok' : (c.cls || 'warn');
      var icon = cls === 'ok' ? '✓' : '!';
      return '<div class="check-line"><span class="check-icon ' + cls + '">' + icon + '</span><div>' + c.text + '</div></div>';
    }).join('');
  }

  /* ================= 刻线分配页 ================= */
  function renderAllocation() {
    var ev = A.evaluateAllocation(D, alloc);
    var track = A.analyzeReturnTracks(D, alloc);

    // 预算条
    $('#budget-total').textContent = D.tickBudget;
    $('#budget-track').innerHTML = ev.rows.map(function (r) {
      var pct = Math.max(0, r.ticks) / D.tickBudget * 100;
      return '<div class="budget-seg" style="width:' + Math.min(100, pct) + '%;background:' + r.color +
        '" title="' + r.groupName + ' ' + r.ticks + ' 格"></div>';
    }).join('');
    $('#budget-used-text').textContent = '已分配 ' + ev.usedTicks + ' / ' + D.tickBudget + ' 格';
    $('#budget-state-text').innerHTML = ev.budgetOk
      ? '<span class="badge badge-green">预算内（余 ' + ev.remainingTicks + ' 格）</span>'
      : '<span class="badge badge-red">超预算 ' + ev.overBudget + ' 格</span>';

    // 分组卡片
    $('#group-cards').innerHTML = ev.rows.map(function (r) {
      var g = D.groups.filter(function (x) { return x.id === r.groupId; })[0];
      var statusBadge = r.readLevel === 'ok'
        ? '<span class="badge badge-green">短途可读</span>'
        : r.readLevel === 'tight' ? '<span class="badge badge-amber">临界估读</span>'
        : '<span class="badge badge-red">短途读不清</span>';
      var viz = '';
      for (var i = 0; i < r.ticks; i++) {
        var major = i % 4 === 0;
        var h = 16 + Math.round(r.tickKm * 8) + (major ? 6 : 0);
        viz += '<span class="tick-line ' + (major ? 'major' : '') + '" style="height:' + Math.min(40, h) + 'px;background:' + r.color + '"></span>';
      }
      var warn = '';
      if (r.readLevel === 'unreadable') warn = '<div class="warn-text" data-role="readnote">关键短途段 ' + r.shortSegKm + ' km 短于刻线格 ' + r.tickKm + ' km，段端落在刻线之间，读不清。</div>';
      else if (r.rangeGapKm > 0) warn = '<div class="warn-text" data-role="readnote">量程 ' + r.rangeKm.toFixed(2) + ' km 小于该组最长需求 ' + r.designLegKm + ' km，需多次挪尺。</div>';
      else warn = '<div class="ok-text" data-role="readnote">量程覆盖最长需求，且 ' + r.tickKm + ' km 分度可分辨 ' + r.shortSegKm + ' km 短途段。</div>';
      return '<div class="group-card" style="--gc:' + r.color + '" data-gid="' + r.groupId + '">' +
        '<h4><span class="legend-dot" style="background:' + r.color + '"></span>' + r.groupName +
        ' <span class="muted" style="font-weight:500;font-size:12px">' + r.size + ' 人</span></h4>' +
        '<div class="g-size">' + g.needNote + '</div>' +
        '<div class="tick-viz">' + viz + '</div>' +
        '<div class="range-row" style="grid-template-columns:74px 1fr 58px"><span>刻线数</span>' +
        '<input type="range" min="1" max="24" step="1" value="' + r.ticks + '" data-gid="' + r.groupId + '" data-field="ticks">' +
        '<output data-out="ticks">' + r.ticks + ' 格</output></div>' +
        '<div class="range-row" style="grid-template-columns:74px 1fr 58px"><span>刻线值</span>' +
        '<select data-gid="' + r.groupId + '" data-field="tickKm">' +
        D.tickChoices.map(function (c) { return '<option value="' + c + '"' + (Math.abs(c - r.tickKm) < 1e-9 ? ' selected' : '') + '>' + c + ' km/格</option>'; }).join('') +
        '</select><output data-out="tickKm">' + r.tickKm + ' km</output></div>' +
        '<div class="metric-grid">' +
        '<div class="m"><span class="v" data-m="range">' + r.rangeKm.toFixed(2) + ' km</span>量程（' + r.ticks + '×' + r.tickKm + '）</div>' +
        '<div class="m"><span class="v" data-m="demand">' + r.designLegKm + ' km</span>最长绕行需求</div>' +
        '<div class="m"><span class="v" data-m="short">' + r.shortSegKm + ' km</span>关键短途段</div>' +
        '<div class="m"><span class="v" data-m="prec">±' + r.readingPrecisionKm.toFixed(2) + ' km</span>估读精度</div>' +
        '</div>' +
        '<div style="margin-top:4px" data-role="readbadge">' + statusBadge + '</div>' +
        warn +
        '</div>';
    }).join('');

    $('#tradeoff-note').textContent = A.recommendAllocation(D).tradeoffNote;
    renderVerifyTable(track);

    // 控件事件（容器委托，重渲染后依然有效）
    $$('#group-cards [data-field]').forEach(function (ctrl) {
      var evt = ctrl.tagName === 'SELECT' ? 'change' : 'input';
      ctrl.addEventListener(evt, function () {
        var gid = ctrl.dataset.gid, field = ctrl.dataset.field;
        alloc[gid][field] = field === 'tickKm' ? parseFloat(ctrl.value) : parseInt(ctrl.value, 10);
        syncAllocationLive();
      });
    });
  }

  /** 拖动刻线控件时局部刷新指标，避免整卡重建打断操作 */
  function syncAllocationLive() {
    var ev = A.evaluateAllocation(D, alloc);
    $('#budget-used-text').textContent = '已分配 ' + ev.usedTicks + ' / ' + D.tickBudget + ' 格';
    $('#budget-state-text').innerHTML = ev.budgetOk
      ? '<span class="badge badge-green">预算内（余 ' + ev.remainingTicks + ' 格）</span>'
      : '<span class="badge badge-red">超预算 ' + ev.overBudget + ' 格</span>';
    $('#budget-track').innerHTML = ev.rows.map(function (r) {
      return '<div class="budget-seg" style="width:' + Math.min(100, Math.max(0, r.ticks) / D.tickBudget * 100) + '%;background:' + r.color + '"></div>';
    }).join('');
    ev.rows.forEach(function (r) {
      var card = $('#group-cards .group-card[data-gid="' + r.groupId + '"]');
      if (!card) return;
      $('[data-out="ticks"]', card).textContent = r.ticks + ' 格';
      $('[data-out="tickKm"]', card).textContent = r.tickKm + ' km';
      $('[data-m="range"]', card).textContent = r.rangeKm.toFixed(2) + ' km';
      $('[data-m="prec"]', card).textContent = '±' + r.readingPrecisionKm.toFixed(2) + ' km';
      var badge = $('[data-role="readbadge"]', card);
      if (badge) {
        badge.innerHTML = r.readLevel === 'ok'
          ? '<span class="badge badge-green">短途可读</span>'
          : r.readLevel === 'tight' ? '<span class="badge badge-amber">临界估读</span>'
          : '<span class="badge badge-red">短途读不清</span>';
      }
      var note = $('[data-role="readnote"]', card);
      if (note) {
        if (r.readLevel === 'unreadable') {
          note.className = 'warn-text';
          note.textContent = '关键短途段 ' + r.shortSegKm + ' km 短于刻线格 ' + r.tickKm + ' km，段端落在刻线之间，读不清。';
        } else if (r.rangeGapKm > 0) {
          note.className = 'warn-text';
          note.textContent = '量程 ' + r.rangeKm.toFixed(2) + ' km 小于该组最长需求 ' + r.designLegKm + ' km，需多次挪尺。';
        } else {
          note.className = 'ok-text';
          note.textContent = '量程覆盖最长需求，且 ' + r.tickKm + ' km 分度可分辨 ' + r.shortSegKm + ' km 短途段。';
        }
      }
      var viz = $('.tick-viz', card);
      if (viz) {
        viz.innerHTML = '';
        for (var i = 0; i < r.ticks; i++) {
          var major = i % 4 === 0;
          var h = Math.min(40, 16 + Math.round(r.tickKm * 8) + (major ? 6 : 0));
          var span = document.createElement('span');
          span.className = 'tick-line ' + (major ? 'major' : '');
          span.style.height = h + 'px'; span.style.background = r.color;
          viz.appendChild(span);
        }
      }
    });
    renderVerifyTable(A.analyzeReturnTracks(D, alloc));
  }

  /* ================= 轨迹核验页 ================= */
  function renderVerify() {
    renderVerifyTable(A.analyzeReturnTracks(D, alloc));
  }

  function renderVerifyTable(res) {
    var title = $('#verdict-title'), conclusion = $('#verdict-conclusion');
    if (title) title.textContent = '核验结论：被误导的是「' + res.verdict.misledGroupName + '」的返程';
    if (conclusion) conclusion.textContent = res.verdict.conclusion;
    var tb = $('#track-tbody');
    if (!tb) return;
    tb.innerHTML = res.rows.map(function (r) {
      var misled = r.trackId === res.verdict.misledTrackId;
      return '<tr class="' + (misled ? 'misled' : '') + '">' +
        '<td><b>' + r.leg + '</b><br><span class="muted" style="font-size:11px">' + r.source + '</span></td>' +
        '<td><span class="dot" style="background:' + r.color + '"></span>' + r.groupName +
        '<div class="muted" style="font-size:11px">刻尺 ' + r.ticks + ' 格 × ' + r.tickKm + ' km</div></td>' +
        '<td class="num">' + r.chordKm.toFixed(2) + '</td>' +
        '<td class="num">' + r.readingKm.toFixed(2) + '</td>' +
        '<td class="num"><b>' + r.actualKm.toFixed(2) + '</b></td>' +
        '<td class="num" style="color:' + (r.underestimateKm > 3 ? 'var(--red)' : 'inherit') + '"><b>' + r.underestimateKm.toFixed(2) + '</b></td>' +
        '<td class="num">' + r.underestimatePct + '%</td></tr>';
    }).join('');

    var ev = $('#verify-evidence');
    if (ev) {
      ev.innerHTML = res.rows.map(function (r) {
        var flag = r.trackId === res.verdict.misledTrackId ? '<span class="badge badge-red">被误导</span> ' : '<span class="badge badge-green">基本吻合</span> ';
        return '<li>' + flag + r.groupName + '：刻尺读 ' + r.readingKm.toFixed(2) +
          ' km（直线端点 ' + r.chordKm.toFixed(2) + ' km），实走 ' + r.actualKm.toFixed(2) +
          ' km，少估 <b>' + r.underestimateKm.toFixed(2) + ' km</b>。</li>';
      }).join('') + '<li class="muted">独立 Python 复算见 data/verification_report.json（13 项检查）。</li>';
    }
  }

  /* ================= 快照导出 ================= */
  function exportSnapshot() {
    var payload = {
      schema: 'scale-ruler-live-snapshot/v1',
      exportedAt: new Date().toISOString(),
      allocation: alloc,
      canonical: canon,
      allocationEvaluation: A.evaluateAllocation(D, alloc),
      trackVerification: A.analyzeReturnTracks(D, alloc),
      liveCanvas: studioMap ? {
        projection: studioMap.state.projection,
        ruler: studioMap.state.ruler,
        measurement: studioMap.state.lastMeasurement
      } : null,
      independentReport: report
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'app_measurements_live.json';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast('已导出当前测量快照 app_measurements_live.json');
  }

  /* ================= 事件绑定 ================= */
  function bindStatic() {
    $('#btn-open-studio').addEventListener('click', openStudio);
    $('#btn-back-entry').addEventListener('click', function () {
      $('#studio').hidden = true; $('#entry-screen').hidden = false;
      drawEntryPreview();
    });
    $('#btn-verify-entry').addEventListener('click', function () {
      if (report && report.summary.allPass) {
        renderEntryVerifyLine();
        toast('独立复算 ' + report.summary.passed + '/' + report.summary.passed + ' 项通过，详见页面下方与 data/verification_report.json', 4200);
      } else {
        copyText(VERIFY_CMD);
        toast('请在项目根目录运行独立复算命令（已复制）', 3600);
      }
    });
    $('#btn-copy-cmd').addEventListener('click', function () { copyText(VERIFY_CMD); });
    $('#btn-copy-verify').addEventListener('click', function () { copyText(VERIFY_CMD); });
    $('#btn-export-snapshot').addEventListener('click', exportSnapshot);

    $$('#main-tabs .tab').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });

    // 画布工具栏
    $('#tool-mode-pan').addEventListener('click', function () { studioMap && studioMap.setMode('pan'); });
    $('#tool-mode-select').addEventListener('click', function () {
      if (studioMap) { studioMap.setMode('select'); toast('框选模式：在地图上拖出绘制区域矩形'); }
    });
    $$('#proj-seg button').forEach(function (b) {
      b.addEventListener('click', function () { if (studioMap) studioMap.setProjection(b.dataset.proj); });
    });
    $('#tool-zoom-in').addEventListener('click', function () { studioMap && studioMap.zoomBy(1.25); });
    $('#tool-zoom-out').addEventListener('click', function () { studioMap && studioMap.zoomBy(1 / 1.25); });
    $('#tool-fit-coast').addEventListener('click', function () {
      if (!studioMap) return;
      studioMap.state.region = null;
      syncRegionPanel();
      studioMap.fitBounds(D.coastExtent, 44);
      studioMap.setMode('pan');
      toast('已回到跨纬度海岸全幅视图');
    });
    $('#tool-locate-story').addEventListener('click', function () {
      if (studioMap) { studioMap.fitBounds(D.storyExtent, 26); toast('已定位云栖谷步道区（封桥/绕行/轨迹均在此）'); }
    });
    $('#tool-tracks').addEventListener('click', function () {
      if (!studioMap) return;
      studioMap.setTracks(!studioMap.state.showTracks, true);
    });

    $('#btn-select-region').addEventListener('click', function () {
      if (studioMap) { studioMap.setMode('select'); switchTab('canvas'); toast('框选模式：在画布上拖出跨纬度海岸的绘制区域'); }
    });
    $('#btn-full-coast').addEventListener('click', function () {
      if (!studioMap) return;
      studioMap.state.region = Object.assign({}, D.coastExtent);
      studioMap.setMode('pan');
      studioMap.fitBounds(D.coastExtent, 44);
      syncRegionPanel();
      toast('已选取跨纬度海岸全幅作为绘制区域');
    });

    // 刻线页
    $('#btn-apply-reco').addEventListener('click', function () {
      var rec = A.recommendAllocation(D);
      alloc = {};
      Object.keys(rec.allocation).forEach(function (k) { alloc[k] = { ticks: rec.allocation[k].ticks, tickKm: rec.allocation[k].tickKm }; });
      renderAllocation();
      toast('已应用预算内平衡分配（共 ' + rec.totalTicks + ' 格刻线）');
    });
    $('#btn-reset-alloc').addEventListener('click', function () {
      alloc = A.defaultAllocation(D);
      renderAllocation();
      toast('已恢复当日实际发放：家庭 8×0.25 / 老年 6×0.5 / 徒步 16×1 km');
    });
    $('#btn-recheck-tracks').addEventListener('click', function () {
      switchTab('verify');
      renderVerify();
      toast('已按当前刻线分配重新核验三趟返程');
    });

    // 核验页
    $('#btn-reveal-tracks').addEventListener('click', function () {
      switchTab('canvas');
      if (studioMap) studioMap.setTracks(true, true);
    });
    $('#btn-hide-tracks').addEventListener('click', function () {
      if (studioMap) studioMap.setTracks(false, false);
    });
    $('#btn-goto-canvas').addEventListener('click', function () { switchTab('canvas'); });
  }

  /* ================= 启动 ================= */
  document.addEventListener('DOMContentLoaded', function () {
    drawEntryPreview();
    renderCanonTable();
    bindStatic();
    initSheet();
    renderAllocation();
    renderVerify();
    loadReport();
  });
})();
