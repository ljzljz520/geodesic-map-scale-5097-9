/*
 * mapview.js — canvas 地图渲染器（浏览器端，无框架）
 * 依赖全局 MapMath / Geometry / MAP_DATA（由前序 script 提供）。
 * 主制图画布与图幅编辑器的地图层共用 drawMapLayers。
 */
(function () {
  'use strict';
  var MM = window.MapMath;
  var G = window.Geometry;

  var COLORS = {
    sea: '#dceef5', seaDeep: '#c6e2ef',
    land: '#eaf0da', landEdge: '#274c63',
    grid: 'rgba(38,74,102,0.22)', gridLabel: 'rgba(30,60,84,0.72)',
    river: '#4dabf7',
    rulerBody: '#f3e2b8', rulerEdge: '#1f2933', rulerTick: '#1f2933',
    amber: '#f08c00', red: '#e03131'
  };

  function projectPoint(t, lon, lat) { return G.geoToScreen(t, lon, lat); }

  function traceGeoPolyline(ctx, t, points, sampleStepDeg) {
    ctx.beginPath();
    var started = false;
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      var q = projectPoint(t, p[0], p[1]);
      if (!started) { ctx.moveTo(q[0], q[1]); started = true; }
      else ctx.lineTo(q[0], q[1]);
    }
  }

  /** 沿地理矩形边采样，使圆锥投影下的选区边界随曲线弯曲 */
  function traceGeoRect(ctx, t, b) {
    var steps = 24;
    ctx.beginPath();
    var first = true;
    function add(lon, lat) {
      var q = projectPoint(t, lon, lat);
      if (first) { ctx.moveTo(q[0], q[1]); first = false; } else ctx.lineTo(q[0], q[1]);
    }
    for (var i = 0; i <= steps; i++) add(b.lonMin + (b.lonMax - b.lonMin) * i / steps, b.latMin);
    for (var j = 1; j <= steps; j++) add(b.lonMax, b.latMin + (b.latMax - b.latMin) * j / steps);
    for (var k = 1; k <= steps; k++) add(b.lonMax - (b.lonMax - b.lonMin) * k / steps, b.latMax);
    for (var l = 1; l <= steps; l++) add(b.lonMin, b.latMax - (b.latMax - b.latMin) * l / steps);
    ctx.closePath();
  }

  function chooseGridStep(pxPerDeg) {
    var candidates = [0.25, 0.5, 1, 2, 5, 10, 20];
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i] * pxPerDeg >= 78) return candidates[i];
    }
    return 20;
  }

  function drawGraticule(ctx, D, t, w, h) {
    var corners = [[0, 0], [w, 0], [w, h], [0, h]].map(function (c) { return G.screenToGeo(t, c[0], c[1]); });
    var lonMin = Math.min.apply(null, corners.map(function (g) { return g[0]; }));
    var lonMax = Math.max.apply(null, corners.map(function (g) { return g[0]; }));
    var latMin = Math.min.apply(null, corners.map(function (g) { return g[1]; }));
    var latMax = Math.max.apply(null, corners.map(function (g) { return g[1]; }));
    var cLon = (lonMin + lonMax) / 2, cLat = (latMin + latMax) / 2;
    var pA = projectPoint(t, cLon, cLat), pB = projectPoint(t, cLon, cLat + 1);
    var pxPerDegLat = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
    var step = chooseGridStep(pxPerDegLat);

    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = COLORS.grid;
    ctx.fillStyle = COLORS.gridLabel;
    ctx.font = '10px "SFMono-Regular", Consolas, monospace';

    var lon0 = Math.ceil(lonMin / step) * step;
    for (var lon = lon0; lon <= lonMax + 1e-9; lon += step) {
      ctx.beginPath();
      for (var la = latMin - 2; la <= latMax + 2; la += Math.max(0.2, step / 4)) {
        var q = projectPoint(t, lon, la);
        if (la === latMin - 2) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      }
      ctx.stroke();
      var lbl = projectPoint(t, lon, latMin);
      if (lbl[1] > 0 && lbl[1] < h - 14 && lbl[0] > 4 && lbl[0] < w - 30) {
        ctx.fillText(lon.toFixed(step < 1 ? 2 : 0) + '°E', lbl[0] + 3, Math.min(h - 6, lbl[1] + 12));
      }
    }
    var lat0 = Math.ceil(latMin / step) * step;
    for (var lat = lat0; lat <= latMax + 1e-9; lat += step) {
      ctx.beginPath();
      for (var lo = lonMin - 2; lo <= lonMax + 2; lo += Math.max(0.2, step / 4)) {
        var q2 = projectPoint(t, lo, lat);
        if (lo === lonMin - 2) ctx.moveTo(q2[0], q2[1]); else ctx.lineTo(q2[0], q2[1]);
      }
      ctx.stroke();
      var lbl2 = projectPoint(t, lonMin, lat);
      if (lbl2[0] > 4 && lbl2[0] < w - 10 && lbl2[1] > 10 && lbl2[1] < h - 4) {
        ctx.fillText(lat.toFixed(step < 1 ? 2 : 0) + '°N', Math.max(4, lbl2[0] + 4), lbl2[1] - 3);
      }
    }
    ctx.restore();
    return step;
  }

  function drawLandAndCoast(ctx, D, t) {
    // 陆域多边形：海岸线（南→北）+ 西侧闭合到远海/图边
    var westLon = 115.2, northLat = 47.2, southLat = 20.8;
    var poly = D.coast.map(function (p) { return [p[0], p[1]]; });
    poly.push([westLon, northLat], [westLon, southLat], [D.coast[0][0], D.coast[0][1]]);
    ctx.beginPath();
    poly.forEach(function (p, i) {
      var q = projectPoint(t, p[0], p[1]);
      if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
    });
    ctx.closePath();
    ctx.fillStyle = COLORS.land;
    ctx.fill();

    // 岛屿
    D.islands.forEach(function (loop) {
      ctx.beginPath();
      loop.forEach(function (p, i) {
        var q = projectPoint(t, p[0], p[1]);
        if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      });
      ctx.closePath();
      ctx.fillStyle = COLORS.land;
      ctx.fill();
      ctx.strokeStyle = COLORS.landEdge;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    });

    // 海岸线主脊
    traceGeoPolyline(ctx, t, D.coast);
    ctx.strokeStyle = COLORS.landEdge;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function drawRiver(ctx, D, t) {
    traceGeoPolyline(ctx, t, D.river);
    ctx.strokeStyle = COLORS.river;
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function drawTrail(ctx, D, t, key) {
    var tr = D.trails[key];
    if (!tr) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // 白色衬底
    traceGeoPolyline(ctx, t, tr.points);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = tr.width + 2.6;
    if (tr.dash) ctx.setLineDash(tr.dash);
    ctx.stroke();
    // 彩色线
    traceGeoPolyline(ctx, t, tr.points);
    ctx.strokeStyle = tr.color;
    ctx.lineWidth = tr.width;
    ctx.stroke();
    ctx.restore();
  }

  function drawHiddenTracks(ctx, D, t) {
    D.hiddenTracks.forEach(function (tr) {
      var g = D.groups.filter(function (x) { return x.id === tr.groupId; })[0];
      var color = g ? g.color : '#e03131';
      ctx.save();
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.shadowColor = color; ctx.shadowBlur = 7;
      traceGeoPolyline(ctx, t, tr.points);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.6;
      ctx.globalAlpha = 0.92;
      ctx.stroke();
      ctx.restore();
      var s = projectPoint(t, tr.points[0][0], tr.points[0][1]);
      var e = projectPoint(t, tr.points[tr.points.length - 1][0], tr.points[tr.points.length - 1][1]);
      [s, e].forEach(function (q, i) {
        ctx.beginPath();
        ctx.arc(q[0], q[1], i === 0 ? 5 : 6, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? '#ffffff' : color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = color;
        ctx.stroke();
      });
    });
  }

  function drawPlaceMarker(ctx, D, t, p, labelAll) {
    var q = projectPoint(t, p.lon, p.lat);
    var text = p.name;
    ctx.save();
    ctx.textBaseline = 'middle';
    if (p.kind === 'bridge') {
      ctx.beginPath(); ctx.arc(q[0], q[1], 8, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.red; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px "Noto Sans CJK SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('封', q[0], q[1] + 0.5);
      if (labelAll) {
        ctx.font = 'bold 11.5px "Noto Sans CJK SC", sans-serif';
        ctx.textAlign = 'left';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.strokeText(text, q[0] + 11, q[1] - 10);
        ctx.fillStyle = COLORS.red;
        ctx.fillText(text, q[0] + 11, q[1] - 10);
      }
      ctx.restore();
      return;
    }
    var shape = p.kind === 'summit' ? 'triangle' : (p.kind === 'crossing' ? 'diamond' : 'circle');
    var color = p.kind === 'summit' ? '#7048e8' : p.kind === 'crossing' ? '#f08c00' :
      p.kind === 'port' ? '#0b7285' : p.kind === 'town' ? '#102a43' :
      p.kind === 'lighthouse' ? '#e8590c' : '#486581';
    ctx.beginPath();
    if (shape === 'triangle') {
      ctx.moveTo(q[0], q[1] - 7); ctx.lineTo(q[0] + 6.5, q[1] + 5); ctx.lineTo(q[0] - 6.5, q[1] + 5);
      ctx.closePath();
    } else if (shape === 'diamond') {
      ctx.moveTo(q[0], q[1] - 6); ctx.lineTo(q[0] + 6, q[1]); ctx.lineTo(q[0], q[1] + 6); ctx.lineTo(q[0] - 6, q[1]);
      ctx.closePath();
    } else {
      ctx.arc(q[0], q[1], p.kind === 'town' ? 5 : 4, 0, Math.PI * 2);
    }
    ctx.fillStyle = color; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();

    var regional = p.kind === 'town' || p.kind === 'lighthouse';
    if (labelAll || regional) {
      ctx.font = (regional ? 'bold 12px' : '11px') + ' "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.lineWidth = 3.2; ctx.strokeStyle = 'rgba(255,255,255,.92)';
      var ly = p.kind === 'town' ? q[1] - 12 : q[1] + 14;
      ctx.strokeText(text, q[0] + 9, ly);
      ctx.fillStyle = regional ? '#102a43' : '#334e68';
      ctx.fillText(text, q[0] + 9, ly);
    }
    ctx.restore();
  }

  /** 地图图层（不含屏幕叠加的刻尺/橡皮筋），可在裁剪后的图幅框内复用 */
  function drawMapLayers(ctx, D, t, bounds, opts) {
    opts = opts || {};
    ctx.save();
    ctx.fillStyle = COLORS.sea;
    ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
    drawGraticule(ctx, D, t, bounds.w + bounds.x * 0, bounds.h); // 网格按逻辑画布尺寸
    // 上面的网格以 (0,0,w,h) 解释；图幅调用时 bounds 即整张图纸坐标，变换也是图纸坐标，
    // 故网格视口应传图纸宽高。
    drawLandAndCoast(ctx, D, t);
    drawRiver(ctx, D, t);
    ['boardwalk', 'main', 'detour', 'ridge'].forEach(function (k) { drawTrail(ctx, D, t, k); });
    if (opts.showTracks) drawHiddenTracks(ctx, D, t);

    // 故事区缩放判定：游客中心↔云顶屏幕距离
    var c = D.places.filter(function (p) { return p.id === 'center'; })[0];
    var y = D.places.filter(function (p) { return p.id === 'summit'; })[0];
    var qc = projectPoint(t, c.lon, c.lat), qy = projectPoint(t, y.lon, y.lat);
    var storyPx = Math.hypot(qc[0] - qy[0], qc[1] - qy[1]);
    var labelAll = storyPx > 110 || !!opts.forceStoryLabels;
    D.places.forEach(function (p) { drawPlaceMarker(ctx, D, t, p, labelAll); });

    if (opts.region) {
      traceGeoRect(ctx, t, opts.region);
      ctx.fillStyle = 'rgba(240,140,0,0.08)';
      ctx.fill();
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLORS.amber;
      ctx.stroke();
      ctx.setLineDash([]);
      var q0 = projectPoint(t, opts.region.lonMin, opts.region.latMax);
      ctx.font = 'bold 12px "Noto Sans CJK SC", sans-serif';
      ctx.fillStyle = '#b35c00';
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,253,247,.95)';
      var tag = '绘制区域（跨纬度海岸带）';
      ctx.strokeText(tag, q0[0] + 6, q0[1] - 8);
      ctx.fillText(tag, q0[0] + 6, q0[1] - 8);
    }
    ctx.restore();
  }

  /** 刻尺（屏幕线段）绘制 + 端点手柄 */
  function drawRuler(ctx, t, r, interaction) {
    interaction = interaction || {};
    var m = G.measureRuler(t, r);
    var dx = r.x2 - r.x1, dy = r.y2 - r.y1;
    var L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux;
    ctx.save();
    ctx.lineCap = 'round';

    // 尺身外框 + 尺面
    ctx.beginPath(); ctx.moveTo(r.x1, r.y1); ctx.lineTo(r.x2, r.y2);
    ctx.strokeStyle = COLORS.rulerEdge; ctx.lineWidth = 12; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(r.x1, r.y1); ctx.lineTo(r.x2, r.y2);
    ctx.strokeStyle = COLORS.rulerBody; ctx.lineWidth = 8.5; ctx.stroke();

    // 刻线：每 16px 小刻，每 4 格大刻
    var minor = 16;
    var count = Math.floor(L / minor);
    for (var i = 0; i <= count; i++) {
      var d = i * minor;
      var px = r.x1 + ux * d, py = r.y1 + uy * d;
      var major = i % 4 === 0;
      var half = major ? 6.5 : 3.6;
      ctx.beginPath();
      ctx.moveTo(px - nx * half, py - ny * half);
      ctx.lineTo(px + nx * half, py + ny * half);
      ctx.strokeStyle = COLORS.rulerTick;
      ctx.lineWidth = major ? 1.8 : 1;
      ctx.stroke();
    }
    // 两端端刻
    [[r.x1, r.y1], [r.x2, r.y2]].forEach(function (p) {
      ctx.beginPath();
      ctx.moveTo(p[0] - nx * 9, p[1] - ny * 9);
      ctx.lineTo(p[0] + nx * 9, p[1] + ny * 9);
      ctx.strokeStyle = COLORS.rulerEdge; ctx.lineWidth = 2.4; ctx.stroke();
    });

    // 端点手柄
    [['ep1', r.x1, r.y1], ['ep2', r.x2, r.y2]].forEach(function (h) {
      var hover = interaction.hover === h[0] || interaction.drag === h[0];
      ctx.beginPath();
      ctx.arc(h[1], h[2], hover ? 9 : 7, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = COLORS.amber;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(h[1], h[2], 2.6, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.amber;
      ctx.fill();
    });

    // P1/P2 标注
    ctx.font = 'bold 11px "SFMono-Regular", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#7a4a00';
    ctx.fillText('P1', r.x1 - nx * 16 - ux * 10, r.y1 - ny * 16 - uy * 10 + 4);
    ctx.fillText('P2', r.x2 + nx * 16 + ux * 10, r.y2 + ny * 16 + uy * 10 + 4);
    ctx.restore();
    return m;
  }

  function hitRuler(r, x, y) {
    function near(px, py, rad) { return Math.hypot(x - px, y - py) <= rad; }
    if (near(r.x1, r.y1, 12)) return 'ep1';
    if (near(r.x2, r.y2, 12)) return 'ep2';
    var dx = r.x2 - r.x1, dy = r.y2 - r.y1;
    var L2 = dx * dx + dy * dy || 1;
    var t = ((x - r.x1) * dx + (y - r.y1) * dy) / L2;
    if (t >= -0.05 && t <= 1.05) {
      var px = r.x1 + dx * Math.max(0, Math.min(1, t));
      var py = r.y1 + dy * Math.max(0, Math.min(1, t));
      if (Math.hypot(x - px, y - py) <= 11) return 'body';
    }
    return null;
  }

  function drawRubberRect(ctx, rect) {
    if (!rect || rect.w < 2 || rect.h < 2) return;
    ctx.save();
    ctx.fillStyle = 'rgba(240,140,0,0.12)';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = COLORS.amber;
    ctx.lineWidth = 2;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setLineDash([]);
    ctx.font = 'bold 11px Consolas, monospace';
    var label = Math.round(rect.w) + ' × ' + Math.round(rect.h) + ' px';
    var tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(16,42,67,.85)';
    ctx.fillRect(rect.x, Math.max(0, rect.y - 22), tw, 18);
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, rect.x + 6, Math.max(9, rect.y - 13));
    ctx.restore();
  }

  /** 主画布完整场景 */
  function drawScene(ctx, D, v) {
    ctx.clearRect(0, 0, v.w, v.h);
    drawMapLayers(ctx, D, v.transform, { x: 0, y: 0, w: v.w, h: v.h }, {
      showTracks: v.showTracks, region: v.region, forceStoryLabels: v.forceStoryLabels
    });
    if (v.dragRect) drawRubberRect(ctx, v.dragRect);
    var m = drawRuler(ctx, v.transform, v.ruler, { hover: v.hoverRuler, drag: v.dragRuler });
    return m;
  }

  window.MapRenderer = {
    COLORS: COLORS,
    drawScene: drawScene,
    drawMapLayers: drawMapLayers,
    drawRuler: drawRuler,
    drawRubberRect: drawRubberRect,
    hitRuler: hitRuler,
    traceGeoRect: traceGeoRect,
    projectPoint: projectPoint
  };
})();
