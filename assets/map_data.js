/*
 * map_data.js — 项目唯一数据源（UMD）
 * 浏览器经 <script> 加载得到 window.MAP_DATA；Node 经 require 读取。
 * tools/export_data_json.cjs 由本文件生成 data/map_data.json，供 Python 独立复算使用。
 * 所有坐标均为虚构但自洽的 WGS84 经纬度（度），海岸跨 22.4°N–45.6°N。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mapmath.js'));
  } else {
    root.MAP_DATA = factory(root.MapMath);
  }
})(typeof self !== 'undefined' ? self : this, function (MM) {
  'use strict';

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rnd = mulberry32(20261208);

  function gauss(lat, center, sigma, depth) {
    var z = (lat - center) / sigma;
    return depth * Math.exp(-z * z);
  }

  /* 跨纬度海岸主脊线：陆地在西、海洋在东；包含多个海湾与确定性锯齿 */
  function coastLonAt(lat) {
    var t = (lat - 22.4) / (45.6 - 22.4);
    var lon = 120.35
      + 0.55 * Math.sin(t * Math.PI * 1.7 + 0.4)
      + 0.30 * Math.sin(t * Math.PI * 5.3 + 1.1)
      + (1 - t) * 0.35
      - gauss(lat, 25.6, 0.55, 0.55)   // 南部椰湾
      - gauss(lat, 30.8, 0.42, 0.46)   // 中部砂湾
      - gauss(lat, 33.90, 0.17, 0.62)  // 沧口湾（山谷故事区）
      - gauss(lat, 38.6, 0.62, 0.72)   // 北部大港湾
      - gauss(lat, 42.8, 0.48, 0.42);  // 北端峡湾
    lon += 0.028 * Math.sin(lat * 47.3) + (rnd() - 0.5) * 0.045;
    return lon;
  }

  var coast = [];
  (function buildCoast() {
    var lat;
    for (lat = 22.4; lat <= 45.6001; lat += 0.18) {
      coast.push([+coastLonAt(lat).toFixed(5), +lat.toFixed(3)]);
    }
    // 故事带加密采样，保证放大到山谷时岸线仍平滑
    for (lat = 33.72; lat <= 34.1201; lat += 0.006) {
      coast.push([+coastLonAt(lat).toFixed(5), +lat.toFixed(4)]);
    }
    coast.sort(function (a, b) { return a[1] - b[1]; });
    // 去重
    var dedup = [];
    coast.forEach(function (p) {
      var last = dedup[dedup.length - 1];
      if (!last || Math.abs(last[0] - p[0]) > 1e-9 || Math.abs(last[1] - p[1]) > 1e-9) dedup.push(p);
    });
    coast.length = 0;
    dedup.forEach(function (p) { coast.push(p); });
  })();

  /* 近海岛屿（闭合折线） */
  function island(cx, cy, rx, ry, n, seed) {
    var r = mulberry32(seed);
    var pts = [];
    for (var i = 0; i < n; i++) {
      var a = i / n * Math.PI * 2;
      var wob = 0.75 + r() * 0.5;
      pts.push([+(cx + Math.cos(a) * rx * wob).toFixed(5), +(cy + Math.sin(a) * ry * wob).toFixed(5)]);
    }
    pts.push(pts[0].slice());
    return pts;
  }
  var islands = [
    island(120.58, 33.80, 0.10, 0.05, 14, 11),   // 沧口列岛
    island(120.72, 33.96, 0.06, 0.035, 12, 12),
    island(121.35, 26.15, 0.16, 0.09, 18, 21),   // 南部岛
    island(121.05, 30.95, 0.12, 0.07, 16, 22),
    island(120.95, 38.75, 0.14, 0.08, 18, 31),   // 北部群岛
    island(120.55, 42.95, 0.10, 0.06, 14, 32)
  ];

  /* ---------------- 山谷步道故事区（坐标为虚构自洽数据） ---------------- */

  var places = [
    { id: 'center', name: '沧口游客中心', lon: 120.2050, lat: 33.9050, kind: 'hub' },
    { id: 'harbor', name: '沧口港码头', lon: 120.2320, lat: 33.8920, kind: 'port' },
    { id: 'boardwalk', name: '海岸栈道·观潮台', lon: 120.2260, lat: 33.9000, kind: 'poi' },
    { id: 'shoal', name: '溪谷浅滩', lon: 120.2135, lat: 33.8965, kind: 'poi' },
    { id: 'bridge', name: '观澜桥（今日封闭）', lon: 120.1960, lat: 33.9250, kind: 'bridge' },
    { id: 'oldstone', name: '老石桥（下游绕行点）', lon: 120.2200, lat: 33.9120, kind: 'crossing' },
    { id: 'weir', name: '云溪堰坝（上游涉水点）', lon: 120.1760, lat: 33.9480, kind: 'crossing' },
    { id: 'pavilion', name: '云栖亭', lon: 120.1830, lat: 33.9400, kind: 'poi' },
    { id: 'summit', name: '云顶观景台', lon: 120.1680, lat: 33.9580, kind: 'summit' },
    { id: 'lighthouse', name: '岬角灯塔', lon: 120.7100, lat: 38.6200, kind: 'lighthouse' },
    { id: 'southtown', name: '椰湾镇', lon: 121.1800, lat: 25.6200, kind: 'town' },
    { id: 'northport', name: '北港城', lon: 120.6200, lat: 38.6800, kind: 'town' }
  ];

  /* 青溪（河流），自西北山谷向东南注入沧口湾 */
  var river = [
    [120.1580, 33.9660], [120.1620, 33.9600], [120.1680, 33.9550],
    [120.1730, 33.9500], [120.1760, 33.9480], [120.1790, 33.9430],
    [120.1830, 33.9400], [120.1870, 33.9350], [120.1910, 33.9300],
    [120.1940, 33.9270], [120.1960, 33.9250], [120.1990, 33.9210],
    [120.2020, 33.9170], [120.2060, 33.9130], [120.2100, 33.9100],
    [120.2140, 33.9070], [120.2180, 33.9040], [120.2220, 33.9010],
    [120.2250, 33.8980], [120.2280, 33.8950]
  ];

  /* 山谷步道主线：游客中心 → 浅滩 → 观澜桥 → 云栖亭 → 云顶 */
  var trailMain = [
    [120.2050, 33.9050], [120.2080, 33.9025], [120.2110, 33.9005],
    [120.2135, 33.8985], [120.2135, 33.8965], [120.2115, 33.8945],
    [120.2090, 33.8925], [120.2070, 33.8905], [120.2045, 33.8890],
    [120.2025, 33.8905], [120.2005, 33.8925], [120.1985, 33.8955],
    [120.1970, 33.8990], [120.1960, 33.9030], [120.1955, 33.9070],
    [120.1955, 33.9110], [120.1960, 33.9150], [120.1965, 33.9190],
    [120.1960, 33.9220], [120.1960, 33.9250], [120.1960, 33.9280],
    [120.1950, 33.9310], [120.1925, 33.9335], [120.1895, 33.9360],
    [120.1860, 33.9385], [120.1830, 33.9400], [120.1805, 33.9425],
    [120.1780, 33.9450], [120.1760, 33.9480], [120.1740, 33.9505],
    [120.1715, 33.9530], [120.1695, 33.9555], [120.1680, 33.9580]
  ];

  /* 海岸栈道（老年团路线）：游客中心 → 港 → 观潮台 → 栈道环线 */
  var trailBoardwalk = [
    [120.2050, 33.9050], [120.2090, 33.9035], [120.2130, 33.9020],
    [120.2170, 33.9005], [120.2210, 33.8995], [120.2260, 33.9000],
    [120.2295, 33.8985], [120.2320, 33.8955], [120.2320, 33.8920],
    [120.2290, 33.8900], [120.2250, 33.8890], [120.2210, 33.8900],
    [120.2170, 33.8920], [120.2130, 33.8940], [120.2090, 33.8970],
    [120.2050, 33.9050]
  ];

  /* 封桥后的下游绕行线：桥南接引道 → 老石桥 → 西岸古道 → 回到桥北谷口 */
  var detourDownstream = [
    [120.1960, 33.9220], [120.1990, 33.9200], [120.2020, 33.9170],
    [120.2060, 33.9140], [120.2100, 33.9125], [120.2140, 33.9120],
    [120.2170, 33.9120], [120.2200, 33.9120], [120.2230, 33.9115],
    [120.2220, 33.9095], [120.2190, 33.9085], [120.2150, 33.9080],
    [120.2110, 33.9090], [120.2070, 33.9110], [120.2030, 33.9140],
    [120.1990, 33.9180], [120.1960, 33.9250]
  ];

  /* 山脊环线（徒步团上午登顶路线） */
  var ridgeLoop = [
    [120.1680, 33.9580], [120.1640, 33.9610], [120.1600, 33.9640],
    [120.1570, 33.9670], [120.1580, 33.9710], [120.1620, 33.9730],
    [120.1670, 33.9710], [120.1710, 33.9670], [120.1730, 33.9630],
    [120.1715, 33.9590], [120.1680, 33.9580]
  ];

  /*
   * 徒步团当日实际返程 GPS 轨迹（事后归档、初始不显露）：
   * 云顶沿主线北段下到封闭的观澜桥 → 沿封桥下游绕行线走到老石桥过河 →
   * 经河口路回到游客中心；叠加少量 GPS 摆动点。
   */
  var hikerReturnPoints = [];
  trailMain.slice(20).reverse().forEach(function (p) { hikerReturnPoints.push([p[0], p[1]]); }); // 云顶 → 观澜桥北端
  // 封桥后先折返上游探查云溪堰坝涉水点（水大不可过），再退回桥北
  trailMain.slice(21, 29).forEach(function (p) { hikerReturnPoints.push([p[0], p[1]]); });
  trailMain.slice(20, 29).reverse().forEach(function (p) { hikerReturnPoints.push([p[0], p[1]]); });
  hikerReturnPoints.push([120.1966, 33.9236]); // 桥南封闭围挡处的 GPS 摆动
  detourDownstream.slice(0, 9).forEach(function (p) { // 桥南 → 下游老石桥过河点
    hikerReturnPoints.push([p[0] + (rnd() - 0.5) * 0.0006, p[1] + (rnd() - 0.5) * 0.0006]);
  });
  [
    [120.2220, 33.9097], [120.2192, 33.9087], [120.2152, 33.9082],
    [120.2120, 33.9094], [120.2100, 33.9075], [120.2080, 33.9060],
    [120.2060, 33.9052], [120.2050, 33.9050]
  ].forEach(function (p) { hikerReturnPoints.push(p); });

  /* ---------------- 当日客群与刻线预算 ---------------- */

  var tickBudget = 30; // 当日制图程序可发放的刻线格总数

  var groups = [
    {
      id: 'family', name: '亲子家庭团', size: 12, color: '#2f9e44',
      routeId: 'trailMain', turnPoint: [120.2135, 33.8965],
      designLegKm: 1.6, shortSegKm: 0.35,
      needNote: '只走到溪谷浅滩即折返，关键短途段约 0.35 km，需要细刻线',
      issued: { ticks: 8, tickKm: 0.25 }
    },
    {
      id: 'senior', name: '老年观光团', size: 18, color: '#e8590c',
      routeId: 'trailBoardwalk', turnPoint: [120.2260, 33.9000],
      designLegKm: 2.5, shortSegKm: 0.6,
      needNote: '海岸栈道环线，步程短、路况平，0.5 km 刻线即可读',
      issued: { ticks: 6, tickKm: 0.5 }
    },
    {
      id: 'hiker', name: '徒步爱好者团', size: 9, color: '#1971c2',
      routeId: 'trailMain+ridge', turnPoint: [120.1680, 33.9580],
      designLegKm: 16.0, shortSegKm: 0.4,
      needNote: '计划穿越观澜桥登云顶；封桥后最长绕行约 15 km，又有 0.4 km 山脊短段',
      issued: { ticks: 16, tickKm: 1.0 }
    }
  ];

  /* ---------------- 未显露的实走轨迹（核验用，初始不对客群/操作者显示） ---------------- */

  var hiddenTracks = [
    {
      id: 'track_family_return', groupId: 'family', leg: '返程（浅滩→游客中心）',
      source: '当日手持 GPS 轨迹组 A（事后归档）',
      points: [
        [120.2135, 33.8965], [120.2140, 33.8974], [120.2136, 33.8984],
        [120.2124, 33.8995], [120.2110, 33.9005], [120.2097, 33.9013],
        [120.2082, 33.9024], [120.2067, 33.9035], [120.2050, 33.9050]
      ]
    },
    {
      id: 'track_senior_return', groupId: 'senior', leg: '返程（观潮台→海岸栈道直段→游客中心）',
      source: '当日手持 GPS 轨迹组 B（事后归档）',
      points: [
        [120.2260, 33.9000], [120.2238, 33.8994], [120.2212, 33.8995],
        [120.2188, 33.9002], [120.2162, 33.9010], [120.2132, 33.9020],
        [120.2102, 33.9032], [120.2074, 33.9042], [120.2050, 33.9050]
      ]
    },
    {
      id: 'track_hiker_return', groupId: 'hiker', leg: '返程（云顶→封桥下游绕行→游客中心）',
      source: '当日手持 GPS 轨迹组 C（事后归档）',
      points: hikerReturnPoints
    }
  ];

  /* ---------------- 跨纬度底图范围与基准核对场景 ---------------- */

  var coastExtent = { lonMin: 118.70, lonMax: 122.30, latMin: 22.40, latMax: 45.60 };
  var storyExtent = { lonMin: 120.14, lonMax: 120.25, latMin: 33.885, latMax: 33.970 };

  var canonical = {
    note: '固定逻辑画幅下的可复算基准流程：初始适配跨纬度海岸全幅 → 沿海岸狭长带拖选绘制区域 → 成图适配 → 标尺端点地距核对',
    canvas: { width: 1000, height: 720, padding: 30 },
    initialFit: { extent: 'coastExtent', projection: 'mercator' },
    selectionDrag: { x: 430, y: 24, width: 140, height: 672 },
    finalFit: { padding: 30 },
    ruler: { x1: 410, y1: 652, x2: 590, y2: 652 }, // 刻尺长 180 逻辑像素，水平，横亘南部海岸带
    canvasProjections: ['mercator', 'eqc', 'lcc'],
    sheet: {
      width: 1120, height: 792,
      region: 'selectedRegion',
      projection: 'mercator',
      padding: 24,
      states: {
        normal: {
          label: '常规拼版',
          frame: { x: 64, y: 92, w: 992, h: 596 },
          bar: { x: 470, y: 628, len: 180 }
        },
        squeezed: {
          label: '版心挤压后',
          frame: { x: 150, y: 150, w: 820, h: 470 },
          bar: { x: 470, y: 250, len: 180 }
        }
      }
    }
  };

  return {
    meta: {
      title: '海岸山谷地图比例尺工作台',
      subtitle: '跨纬度海岸底图 · 封桥绕行 · 有限刻线分配 · 实走轨迹核验',
      crs: 'WGS84 经纬度 + 三种投影',
      buildSeed: 20261208
    },
    coastExtent: coastExtent,
    storyExtent: storyExtent,
    coast: coast,
    islands: islands,
    river: river,
    places: places,
    trails: {
      main: { id: 'trailMain', name: '山谷步道主线', points: trailMain, color: '#343a40', width: 3 },
      boardwalk: { id: 'trailBoardwalk', name: '海岸栈道', points: trailBoardwalk, color: '#0ca678', width: 3 },
      detour: { id: 'detourDownstream', name: '封桥下游绕行线', points: detourDownstream, color: '#e03131', width: 3.5, dash: [10, 6] },
      ridge: { id: 'ridgeLoop', name: '山脊环线', points: ridgeLoop, color: '#7048e8', width: 2.5, dash: [6, 5] }
    },
    bridge: places[4],
    tickBudget: tickBudget,
    tickChoices: [0.1, 0.25, 0.5, 1, 2],
    groups: groups,
    hiddenTracks: hiddenTracks,
    canonical: canonical
  };
});
