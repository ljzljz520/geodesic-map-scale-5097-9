/*
 * mapmath.js — 地图投影与大地测量内核（无 DOM 依赖）
 * 同时以浏览器全局 MapMath 与 Node CommonJS 形式导出，供画布程序与独立复算脚本共用同一套定义；
 * 独立复算工具 tools/verify_distances.py 使用 Python 另行实现一遍，不引用本文件。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MapMath = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var WGS84_A = 6378137.0;
  var WGS84_F = 1 / 298.257223563;
  var WGS84_B = WGS84_A * (1 - WGS84_F);
  var R_SPHERE = 6371000.0; // 投影正算采用的球体半径

  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* ---------- 大地距离：Vincenty 反算（WGS84 椭球） ---------- */

  function vincentyMeters(a, b) {
    var lon1 = a[0], lat1 = a[1], lon2 = b[0], lat2 = b[1];
    var phi1 = toRad(lat1), phi2 = toRad(lat2);
    var L = toRad(lon2 - lon1);
    var U1 = Math.atan((1 - WGS84_F) * Math.tan(phi1));
    var U2 = Math.atan((1 - WGS84_F) * Math.tan(phi2));
    var sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
    var sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);

    var lambda = L, lambdaPrev, iter = 0;
    var sinSigma, cosSigma, sigma, sinAlpha, cosSqAlpha, cos2SigmaM;
    do {
      var sinLambda = Math.sin(lambda), cosLambda = Math.cos(lambda);
      sinSigma = Math.sqrt(
        Math.pow(cosU2 * sinLambda, 2) +
        Math.pow(cosU1 * sinU2 - sinU1 * cosU2 * cosLambda, 2)
      );
      if (sinSigma === 0) return 0;
      cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
      sigma = Math.atan2(sinSigma, cosSigma);
      sinAlpha = cosU1 * cosU2 * sinLambda / sinSigma;
      cosSqAlpha = 1 - sinAlpha * sinAlpha;
      cos2SigmaM = cosSqAlpha === 0 ? 0 : cosSigma - 2 * sinU1 * sinU2 / cosSqAlpha;
      var C = WGS84_F / 16 * cosSqAlpha * (4 + WGS84_F * (4 - 3 * cosSqAlpha));
      lambdaPrev = lambda;
      lambda = L + (1 - C) * WGS84_F * sinAlpha * (
        sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM))
      );
      iter++;
    } while (Math.abs(lambda - lambdaPrev) > 1e-12 && iter < 300);

    var uSq = cosSqAlpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
    var A = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    var B = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
    var deltaSigma = B * sinSigma * (
      cos2SigmaM + B / 4 * (
        cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
        B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)
      )
    );
    return WGS84_B * A * (sigma - deltaSigma);
  }

  function haversineMeters(a, b) {
    var dLat = toRad(b[1] - a[1]);
    var dLon = toRad(b[0] - a[0]);
    var lat1 = toRad(a[1]), lat2 = toRad(b[1]);
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R_SPHERE * Math.asin(Math.sqrt(h));
  }

  function distanceMeters(a, b) { return vincentyMeters(a, b); }

  function polylineLengthMeters(points) {
    var total = 0;
    for (var i = 1; i < points.length; i++) total += vincentyMeters(points[i - 1], points[i]);
    return total;
  }

  /** 折线按累计长度取点（用于轨迹点、标尺分段等） */
  function pointAlongPolyline(points, fraction) {
    if (fraction <= 0) return points[0].slice();
    if (fraction >= 1) return points[points.length - 1].slice();
    var segs = [];
    var total = 0;
    for (var i = 1; i < points.length; i++) {
      var d = vincentyMeters(points[i - 1], points[i]);
      segs.push(d);
      total += d;
    }
    var target = total * fraction;
    var acc = 0;
    for (var j = 0; j < segs.length; j++) {
      if (acc + segs[j] >= target) {
        var t = segs[j] === 0 ? 0 : (target - acc) / segs[j];
        var p0 = points[j], p1 = points[j + 1];
        return [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
      }
      acc += segs[j];
    }
    return points[points.length - 1].slice();
  }

  /* ---------- 投影：lon/lat(度) -> 投影平面 X/Y(米) ---------- */

  var LCC_DEFAULTS = { phi1: 26, phi2: 42, phi0: 34, lambda0: 120.5 };

  function makeLcc(params) {
    var p = params || LCC_DEFAULTS;
    var phi1 = toRad(p.phi1), phi2 = toRad(p.phi2), phi0 = toRad(p.phi0);
    var lam0 = toRad(p.lambda0);
    var t1 = Math.tan(Math.PI / 4 + phi1 / 2);
    var t2 = Math.tan(Math.PI / 4 + phi2 / 2);
    var n = Math.log(Math.cos(phi1) / Math.cos(phi2)) / Math.log(t2 / t1);
    var F = Math.cos(phi1) * Math.pow(t1, n) / n;
    var rho0 = R_SPHERE * F / Math.pow(Math.tan(Math.PI / 4 + phi0 / 2), n);

    function rhoOf(phi) {
      return R_SPHERE * F / Math.pow(Math.tan(Math.PI / 4 + phi / 2), n);
    }
    return {
      id: 'lcc',
      name: '兰伯特等角圆锥',
      short: 'LCC',
      params: p,
      forward: function (lon, lat) {
        var phi = toRad(lat), lam = toRad(lon);
        var rho = rhoOf(phi);
        var theta = n * (lam - lam0);
        return [rho * Math.sin(theta), rho0 - rho * Math.cos(theta)];
      },
      inverse: function (X, Y) {
        var yp = rho0 - Y;
        var rho = Math.sqrt(X * X + yp * yp);
        var theta = Math.atan2(X, yp);
        var t = Math.pow((R_SPHERE * F) / rho, 1 / n);
        var phi = 2 * Math.atan(t) - Math.PI / 2;
        var lam = lam0 + theta / n;
        return [toDeg(lam), toDeg(phi)];
      },
      scaleFactor: function (lon, lat) {
        var phi = toRad(lat);
        var rho = rhoOf(phi);
        return n * rho / (R_SPHERE * Math.cos(phi));
      }
    };
  }

  var PROJECTIONS = {
    eqc: {
      id: 'eqc',
      name: '等距圆柱投影',
      short: 'EQC',
      description: '经纬度直接等比展开，纬线方向在中高纬被放大；适合教学对照。',
      forward: function (lon, lat) { return [R_SPHERE * toRad(lon), R_SPHERE * toRad(lat)]; },
      inverse: function (X, Y) { return [toDeg(X / R_SPHERE), toDeg(Y / R_SPHERE)]; },
      scaleFactor: function (lon, lat) {
        var c = Math.cos(toRad(lat));
        return { kx: 1 / c, ky: 1, k: 1 / c };
      }
    },
    mercator: {
      id: 'mercator',
      name: 'Web 墨卡托投影',
      short: 'MER',
      description: '等角但高纬面积剧烈放大，30°–46° 海岸带标尺端点地距随位置明显变化。',
      forward: function (lon, lat) {
        var phi = toRad(clamp(lat, -85, 85));
        return [R_SPHERE * toRad(lon), R_SPHERE * Math.log(Math.tan(Math.PI / 4 + phi / 2))];
      },
      inverse: function (X, Y) {
        var lat = toDeg(2 * Math.atan(Math.exp(Y / R_SPHERE)) - Math.PI / 2);
        return [toDeg(X / R_SPHERE), lat];
      },
      scaleFactor: function (lon, lat) {
        var k = 1 / Math.cos(toRad(lat));
        return { kx: k, ky: k, k: k };
      }
    },
    lcc: makeLcc()
  };

  function getProjection(id) { return PROJECTIONS[id] || PROJECTIONS.mercator; }

  /** 给定经纬度包围盒，返回投影平面上的包围盒（采样四角与边中点，兼顾圆锥弯曲） */
  function projectedBounds(proj, bounds) {
    var pts = [
      [bounds.lonMin, bounds.latMin], [bounds.lonMax, bounds.latMin],
      [bounds.lonMax, bounds.latMax], [bounds.lonMin, bounds.latMax],
      [(bounds.lonMin + bounds.lonMax) / 2, bounds.latMin],
      [(bounds.lonMin + bounds.lonMax) / 2, bounds.latMax],
      [bounds.lonMin, (bounds.latMin + bounds.latMax) / 2],
      [bounds.lonMax, (bounds.latMin + bounds.latMax) / 2]
    ];
    var xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    pts.forEach(function (p) {
      var q = proj.forward(p[0], p[1]);
      xmin = Math.min(xmin, q[0]); xmax = Math.max(xmax, q[0]);
      ymin = Math.min(ymin, q[1]); ymax = Math.max(ymax, q[1]);
    });
    return { xmin: xmin, xmax: xmax, ymin: ymin, ymax: ymax };
  }

  /* ---------- 格式化 ---------- */

  function formatMeters(m) {
    if (!isFinite(m)) return '—';
    if (Math.abs(m) >= 1000) return (m / 1000).toFixed(3) + ' km';
    return m.toFixed(1) + ' m';
  }
  function formatKm(m, digits) { return (m / 1000).toFixed(digits == null ? 3 : digits) + ' km'; }
  function formatCoord(lon, lat) {
    function hemi(v, pos, neg) { return Math.abs(v).toFixed(4) + '°' + (v >= 0 ? pos : neg); }
    return hemi(lon, 'E', 'W') + ' ' + hemi(lat, 'N', 'S');
  }
  function formatPx(n) { return n.toFixed(1) + ' px'; }

  return {
    R_SPHERE: R_SPHERE,
    WGS84_A: WGS84_A,
    WGS84_F: WGS84_F,
    toRad: toRad, toDeg: toDeg, clamp: clamp,
    vincentyMeters: vincentyMeters,
    haversineMeters: haversineMeters,
    distanceMeters: distanceMeters,
    polylineLengthMeters: polylineLengthMeters,
    pointAlongPolyline: pointAlongPolyline,
    PROJECTIONS: PROJECTIONS,
    getProjection: getProjection,
    projectedBounds: projectedBounds,
    LCC_DEFAULTS: LCC_DEFAULTS,
    formatMeters: formatMeters, formatKm: formatKm,
    formatCoord: formatCoord, formatPx: formatPx
  };
});
