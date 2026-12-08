/*
 * analysis.js — 有限刻线分配评估 + 未显露实走轨迹核验（浏览器/Node 共用）
 *
 * 刻线模型：每组纸图刻尺由 n 个刻线格（ticks）与每格代表的地面距离 d（tickKm）决定：
 *   量程 range = n*d；最小读数分度 = d（短途段短于 d 即“读不清”）。
 * 核验模型：游客手持直刻尺量返程两端的直线（端点地距 chord），
 * 按刻线分度就近读数 reading = round(chord/d)*d；
 * 与事后归档的未显露 GPS 实走轨迹长度 actual 对照，偏差最大者即被误导的返程。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mapmath.js'));
  } else {
    root.Analysis = factory(root.MapMath);
  }
})(typeof self !== 'undefined' ? self : this, function (MM) {
  'use strict';

  var ROUTE_MAP = {
    trailMain: 'main',
    trailBoardwalk: 'boardwalk',
    trailMain_ridge: 'main+ridge'
  };

  function routePoints(D, routeId) {
    if (routeId === 'trailMain+ridge') {
      return D.trails.main.points.concat(D.trails.ridge.points.slice(1));
    }
    var key = ROUTE_MAP[routeId] || routeId;
    if (key === 'main+ridge') return D.trails.main.points.concat(D.trails.ridge.points.slice(1));
    return D.trails[key] ? D.trails[key].points : D.trails.main.points;
  }

  function nearestIndex(points, target) {
    var best = 0, bestD = Infinity;
    points.forEach(function (p, i) {
      var d = MM.vincentyMeters(p, target);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  /** 组内实际会走到的路线段（家庭在浅滩折返，只取主线到折返点） */
  function groupTravelPoints(D, g) {
    var pts = routePoints(D, g.routeId);
    if (g.id === 'family' && g.turnPoint) {
      var idx = nearestIndex(D.trails.main.points, g.turnPoint);
      return D.trails.main.points.slice(0, idx + 1);
    }
    return pts;
  }

  function segmentStats(points) {
    var lengths = [];
    var total = 0;
    for (var i = 1; i < points.length; i++) {
      var d = MM.vincentyMeters(points[i - 1], points[i]);
      lengths.push(d);
      total += d;
    }
    var min = lengths.length ? Math.min.apply(null, lengths) : 0;
    return { totalKm: total / 1000, minSegmentKm: min / 1000, segmentCount: lengths.length };
  }

  function quantizeReading(chordKm, tickKm) {
    if (!tickKm || tickKm <= 0) return chordKm;
    return Math.round(chordKm / tickKm) * tickKm;
  }

  function defaultAllocation(D) {
    var alloc = {};
    D.groups.forEach(function (g) { alloc[g.id] = { ticks: g.issued.ticks, tickKm: g.issued.tickKm }; });
    return alloc;
  }

  /** 评估当前刻线分配 */
  function evaluateAllocation(D, alloc) {
    alloc = alloc || defaultAllocation(D);
    var rows = D.groups.map(function (g) {
      var spec = alloc[g.id] || g.issued;
      var stats = segmentStats(groupTravelPoints(D, g));
      var shortSeg = g.shortSegKm != null ? g.shortSegKm : stats.minSegmentKm;
      var rangeKm = spec.ticks * spec.tickKm;
      var rangeGapKm = Math.max(0, g.designLegKm - rangeKm);
      var readGapKm = Math.max(0, spec.tickKm - shortSeg);
      var readLevel = 'ok';
      if (spec.tickKm > shortSeg) readLevel = 'unreadable';
      else if (spec.tickKm > shortSeg * 0.6) readLevel = 'tight';
      return {
        groupId: g.id,
        groupName: g.name,
        color: g.color,
        size: g.size,
        ticks: spec.ticks,
        tickKm: spec.tickKm,
        rangeKm: +rangeKm.toFixed(3),
        designLegKm: g.designLegKm,
        rangeGapKm: +rangeGapKm.toFixed(3),
        shortSegKm: +shortSeg.toFixed(3),
        trailMinSegmentKm: +stats.minSegmentKm.toFixed(3),
        routeLengthKm: +stats.totalKm.toFixed(2),
        readLevel: readLevel,
        readGapKm: +readGapKm.toFixed(3),
        readingPrecisionKm: +(spec.tickKm / 2).toFixed(3),
        needNote: g.needNote
      };
    });
    var usedTicks = rows.reduce(function (s, r) { return s + r.ticks; }, 0);
    return {
      rows: rows,
      usedTicks: usedTicks,
      budget: D.tickBudget,
      remainingTicks: D.tickBudget - usedTicks,
      budgetOk: usedTicks <= D.tickBudget,
      overBudget: Math.max(0, usedTicks - D.tickBudget)
    };
  }

  /** 用未显露实走轨迹核验每趟返程被误导的程度 */
  function analyzeReturnTracks(D, alloc) {
    alloc = alloc || defaultAllocation(D);
    var groupById = {};
    D.groups.forEach(function (g) { groupById[g.id] = g; });

    var rows = D.hiddenTracks.map(function (t) {
      var g = groupById[t.groupId];
      var spec = alloc[t.groupId] || g.issued;
      var chordM = MM.vincentyMeters(t.points[0], t.points[t.points.length - 1]);
      var actualM = MM.polylineLengthMeters(t.points);
      var chordKm = chordM / 1000;
      var actualKm = actualM / 1000;
      var readingKm = quantizeReading(chordKm, spec.tickKm);
      var underestimateKm = actualKm - readingKm;
      var chordUnderKm = actualKm - chordKm;
      return {
        trackId: t.id,
        groupId: t.groupId,
        groupName: g.name,
        color: g.color,
        leg: t.leg,
        source: t.source,
        pointCount: t.points.length,
        tickKm: spec.tickKm,
        ticks: spec.ticks,
        chordKm: +chordKm.toFixed(3),
        readingKm: +readingKm.toFixed(3),
        actualKm: +actualKm.toFixed(3),
        underestimateKm: +underestimateKm.toFixed(3),
        chordUnderestimateKm: +chordUnderKm.toFixed(3),
        underestimatePct: actualKm > 0 ? +(100 * underestimateKm / actualKm).toFixed(1) : 0,
        quantizationErrorKm: +(readingKm - chordKm).toFixed(3)
      };
    });

    var misled = rows.slice().sort(function (a, b) { return b.underestimateKm - a.underestimateKm; })[0];
    var verdict = {
      misledTrackId: misled.trackId,
      misledGroupId: misled.groupId,
      misledGroupName: misled.groupName,
      misledLeg: misled.leg,
      maxUnderestimateKm: misled.underestimateKm,
      conclusion: '未显露实走轨迹核验：' + misled.groupName + '的「' + misled.leg +
        '」被纸图刻尺读数误导最严重——刻尺量得直线端点约 ' + misled.readingKm.toFixed(2) +
        ' km（' + misled.tickKm + ' km 分度），当日实走 ' + misled.actualKm.toFixed(2) +
        ' km，少估约 ' + misled.underestimateKm.toFixed(2) + ' km。'
    };
    return { rows: rows, verdict: verdict };
  }

  /**
   * 预算约束下的平衡分配搜索：
   * 枚举每组刻线值档位，n=ceil(design/d)，要求总刻线 ≤ 预算；
   * 目标优先消除短途读不清（d 超过最短段），其次保证量程，再次偏好细分度。
   */
  function recommendAllocation(D) {
    var eval0 = evaluateAllocation(D, defaultAllocation(D));
    var shortById = {};
    eval0.rows.forEach(function (r) { shortById[r.groupId] = r.shortSegKm; });

    var choices = D.tickChoices.slice();
    var best = null;
    function combos(idx, acc) {
      if (idx === D.groups.length) {
        var alloc = {};
        var total = 0;
        var readCost = 0, rangeCost = 0, fineCost = 0;
        D.groups.forEach(function (g, i) {
          var d = acc[i];
          var n = Math.max(1, Math.ceil(g.designLegKm / d - 1e-9));
          alloc[g.id] = { ticks: n, tickKm: d };
          total += n;
          var short = shortById[g.id] || 0.5;
          readCost += Math.max(0, d - short) * 10;
          rangeCost += Math.max(0, g.designLegKm - n * d) * 1;
          fineCost += d * 0.01;
        });
        if (total > D.tickBudget) return;
        var cost = readCost + rangeCost + fineCost + (D.tickBudget - total) * 0.0001;
        if (!best || cost < best.cost) {
          best = { alloc: alloc, totalTicks: total, cost: cost,
            readCost: +readCost.toFixed(3), rangeCost: +rangeCost.toFixed(3) };
        }
        return;
      }
      choices.forEach(function (d) { acc[idx] = d; combos(idx + 1, acc); });
    }
    combos(0, []);

    var before = evaluateAllocation(D, defaultAllocation(D));
    var after = evaluateAllocation(D, best.alloc);
    var checkBefore = analyzeReturnTracks(D, defaultAllocation(D));
    var checkAfter = analyzeReturnTracks(D, best.alloc);
    return {
      allocation: best.alloc,
      totalTicks: best.totalTicks,
      budget: D.tickBudget,
      metrics: after,
      beforeMetrics: before,
      trackCheckBefore: checkBefore,
      trackCheckAfter: checkAfter,
      tradeoffNote: '30 条刻线无法同时让徒步团获得 16 km 量程与 ≤0.4 km 分度（需约 64 格 0.25 km 刻线）；' +
        '搜索给出的平衡方案仍保留徒步团 1 km 粗分度，直线量程对封桥绕行的低估无法靠刻线分配消除，必须改用沿轨迹分段量算或直接标注绕行里程。'
    };
  }

  return {
    routePoints: routePoints,
    groupTravelPoints: groupTravelPoints,
    segmentStats: segmentStats,
    quantizeReading: quantizeReading,
    defaultAllocation: defaultAllocation,
    evaluateAllocation: evaluateAllocation,
    analyzeReturnTracks: analyzeReturnTracks,
    recommendAllocation: recommendAllocation
  };
});
