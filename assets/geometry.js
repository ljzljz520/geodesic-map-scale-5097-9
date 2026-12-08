/*
 * geometry.js — 画布/图幅的视图变换与标尺测量（浏览器与 Node 共用）
 *
 * 变换约定：投影平面坐标 (X,Y)（米）→ 逻辑画布像素 (sx,sy)
 *   sx = a + k * X
 *   sy = b - k * Y
 * 其中 k 为像素/投影米，(a,b) 为偏移。反向变换把标尺端点的屏幕位置
 * 反算为经纬度，再用 Vincenty 求“标尺端点地距”。
 * 换投影、平移、缩放、版心挤压或拖动标尺都会改变端点对应的地理点，
 * 因此端点地距随之变化——这正是本项目要核对的量。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mapmath.js'));
  } else {
    root.Geometry = factory(root.MapMath);
  }
})(typeof self !== 'undefined' ? self : this, function (MM) {
  'use strict';

  function fitTransform(projectionId, bounds, width, height, padding) {
    var proj = MM.getProjection(projectionId);
    var pb = MM.projectedBounds(proj, bounds);
    var pad = padding == null ? 24 : padding;
    var availW = Math.max(10, width - 2 * pad);
    var availH = Math.max(10, height - 2 * pad);
    var spanX = Math.max(1, pb.xmax - pb.xmin);
    var spanY = Math.max(1, pb.ymax - pb.ymin);
    var k = Math.min(availW / spanX, availH / spanY);
    var xc = (pb.xmin + pb.xmax) / 2;
    var yc = (pb.ymin + pb.ymax) / 2;
    return {
      projection: projectionId,
      k: k,
      a: width / 2 - k * xc,
      b: height / 2 + k * yc
    };
  }

  function projectedToScreen(t, X, Y) {
    return [t.a + t.k * X, t.b - t.k * Y];
  }

  function screenToProjected(t, sx, sy) {
    return [(sx - t.a) / t.k, (t.b - sy) / t.k];
  }

  function geoToScreen(t, lon, lat) {
    var p = MM.getProjection(t.projection).forward(lon, lat);
    return projectedToScreen(t, p[0], p[1]);
  }

  function screenToGeo(t, sx, sy) {
    var p = screenToProjected(t, sx, sy);
    return MM.getProjection(t.projection).inverse(p[0], p[1]);
  }

  /** 平移地图：指针拖动 (dx,dy) 像素，内容随指针同向移动 */
  function panTransform(t, dxPx, dyPx) {
    return { projection: t.projection, k: t.k, a: t.a + dxPx, b: t.b + dyPx };
  }

  /** 以屏幕点 (sx,sy) 为锚点缩放 factor 倍 */
  function zoomAt(t, factor, sx, sy) {
    var p = screenToProjected(t, sx, sy);
    var k2 = t.k * factor;
    return {
      projection: t.projection,
      k: k2,
      a: sx - k2 * p[0],
      b: sy + k2 * p[1]
    };
  }

  function rectCorners(r) {
    return [
      [r.x, r.y], [r.x + r.w, r.y],
      [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]
    ];
  }

  /** 屏幕拖选矩形 → 地理包围盒（四角反算后取极值，兼容圆锥投影弯曲） */
  function selectionGeoBounds(t, rect) {
    var geos = rectCorners(rect).map(function (c) { return screenToGeo(t, c[0], c[1]); });
    var lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity;
    geos.forEach(function (g) {
      lonMin = Math.min(lonMin, g[0]); lonMax = Math.max(lonMax, g[0]);
      latMin = Math.min(latMin, g[1]); latMax = Math.max(latMax, g[1]);
    });
    return { lonMin: lonMin, lonMax: lonMax, latMin: latMin, latMax: latMax, corners: geos };
  }

  /**
   * 标尺测量核心：r = {x1,y1,x2,y2}（逻辑像素，画布或图幅坐标系）
   * 返回两端地理坐标、Vincenty 端点地距、像素长度、投影长度、中点畸变系数。
   */
  function measureRuler(t, r) {
    var g1 = screenToGeo(t, r.x1, r.y1);
    var g2 = screenToGeo(t, r.x2, r.y2);
    var groundM = MM.vincentyMeters(g1, g2);
    var screenLenPx = Math.hypot(r.x2 - r.x1, r.y2 - r.y1);
    var projectedM = screenLenPx / t.k;
    var midLon = (g1[0] + g2[0]) / 2;
    var midLat = (g1[1] + g2[1]) / 2;
    var sf = MM.getProjection(t.projection).scaleFactor(midLon, midLat);
    return {
      endpoint1: { lon: g1[0], lat: g1[1] },
      endpoint2: { lon: g2[0], lat: g2[1] },
      groundDistanceM: groundM,
      screenLengthPx: screenLenPx,
      projectedLengthM: projectedM,
      midpoint: { lon: midLon, lat: midLat },
      scaleFactor: sf
    };
  }

  function rulerFromBar(bar) {
    return { x1: bar.x, y1: bar.y, x2: bar.x + bar.len, y2: bar.y };
  }

  /** 图幅框（版心）内适配 region，并把局部变换平移到图幅画布坐标 */
  function fitFrameTransform(projectionId, region, frame, padding) {
    var local = fitTransform(projectionId, region, frame.w, frame.h, padding);
    return {
      projection: projectionId,
      k: local.k,
      a: frame.x + local.a,
      b: frame.y + local.b,
      frame: { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
    };
  }

  function pointInRect(x, y, r) {
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  }

  /**
   * 构建可复算的基准测量快照：
   * 画布三投影场景 + 图幅常规/挤压两状态。Node 生成快照与浏览器核对面板共用。
   */
  function buildCanonicalMeasurements(D) {
    var C = D.canonical;
    var W = C.canvas.width, H = C.canvas.height;

    var t0 = fitTransform(C.initialFit.projection, D[C.initialFit.extent], W, H, C.canvas.padding);
    var drag = C.selectionDrag;
    var dragRect = { x: drag.x, y: drag.y, w: drag.width, h: drag.height };
    var region = selectionGeoBounds(t0, dragRect);

    var canvasScenarios = C.canvasProjections.map(function (pid) {
      var t = fitTransform(pid, region, W, H, C.finalFit.padding);
      var m = measureRuler(t, C.ruler);
      return {
        id: 'canvas_' + pid,
        kind: 'canvas',
        title: '制图画布·' + MM.getProjection(pid).name,
        projection: pid,
        canvas: { width: W, height: H },
        initialTransform: t0,
        selectionDrag: dragRect,
        selectedRegion: { lonMin: region.lonMin, lonMax: region.lonMax, latMin: region.latMin, latMax: region.latMax },
        transform: t,
        ruler: C.ruler,
        measurement: m
      };
    });

    var sheetScenarios = Object.keys(C.sheet.states).map(function (key) {
      var st = C.sheet.states[key];
      var t = fitFrameTransform(C.sheet.projection, region, st.frame, C.sheet.padding);
      var ruler = rulerFromBar(st.bar);
      var m = measureRuler(t, ruler);
      var barCenter = { x: st.bar.x + st.bar.len / 2, y: st.bar.y };
      return {
        id: 'sheet_' + key,
        kind: 'sheet',
        title: '图幅编辑器·' + st.label,
        stateLabel: st.label,
        projection: C.sheet.projection,
        sheet: { width: C.sheet.width, height: C.sheet.height },
        frame: st.frame,
        bar: st.bar,
        ruler: ruler,
        transform: t,
        barCenterInFrame: pointInRect(barCenter.x, barCenter.y, st.frame),
        measurement: m
      };
    });

    return {
      canonicalVersion: 1,
      selectedRegion: { lonMin: region.lonMin, lonMax: region.lonMax, latMin: region.latMin, latMax: region.latMax },
      canvasScenarios: canvasScenarios,
      sheetScenarios: sheetScenarios
    };
  }

  return {
    fitTransform: fitTransform,
    fitFrameTransform: fitFrameTransform,
    projectedToScreen: projectedToScreen,
    screenToProjected: screenToProjected,
    geoToScreen: geoToScreen,
    screenToGeo: screenToGeo,
    panTransform: panTransform,
    zoomAt: zoomAt,
    rectCorners: rectCorners,
    selectionGeoBounds: selectionGeoBounds,
    measureRuler: measureRuler,
    rulerFromBar: rulerFromBar,
    pointInRect: pointInRect,
    buildCanonicalMeasurements: buildCanonicalMeasurements
  };
});
