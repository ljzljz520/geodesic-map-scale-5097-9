/*
 * market_data.js — 市集地图与摊车过磅的静态规范（浏览器/Node 共用 UMD）
 *
 * 坐标仍是虚构但自洽的 WGS84 经纬度，位于现有沧口故事区南侧的沧口市集；
 * 运行台账由 assets/market.js 按固定种子生成，data/market_ledger.json 是同一模型的快照。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MARKET_SPEC = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var acceptance = {
    originalStubCount: 623,          // 原始底联
    recipientStubCount: 80,         // 收件人的底联（独立签验样本）
    receiptClockDeltaMs: 1246,      // 跨席回执最大时差
    crossSeatRetryCount: 46,        // 跨席重试
    sameNameNewOrderPairs: 31,      // 同名新单对
    receivingSeatCount: 9,          // 接手席
    predecessorSignedDocumentCount: 60, // 前任签件
    formalRevisionCount: 90,        // 正式修订
    missedPaymentCount: 0,          // 有效新单漏付
    fieldReviewRounds: 3,           // 现场复核三轮
    inputRatePerSecond: 39,         // 单秒输入
    pickupRequestCount: 2851,       // 领取请求
    verificationChecks: 3,           // 三核
    pickupEndpointCount: 6,         // 领取端
    fullLoadLimitSeconds: 965,      // 满载时限
    p95LatencyLimitMs: 80,         // 受理到领取回执 P95
    processTreeRssLimitMiB: 488,    // 满载进程树 RSS 上限
    cleanupSettleSeconds: 60,      // 清场等待
    coldStartResidualLimitMiB: 23,  // 清场后相对同机冷启余量
    terminalRunCount: 6,           // 终端复跑次数
    eventsPerTerminalRun: 150,      // 每次复跑交件时刻
    photocopyOriginalMm: 300,       // 透明尺原件刻长
    photocopyCopiedMm: 284.4        // 复印后实测刻长（随纸缩小到 94.8%）
  };

  var map = {
    title: '沧口市集地图 · 摊车过磅层',
    crs: 'WGS84 经纬度，复用制图画布的投影变换',
    extent: { lonMin: 120.1985, lonMax: 120.2345, latMin: 33.8875, latMax: 33.9145 },
    aisle: [
      [120.2010, 33.9045], [120.2080, 33.9048], [120.2160, 33.9044],
      [120.2240, 33.9049], [120.2310, 33.9045]
    ]
  };

  var seats = [
    { id: 'SEAT-01', name: '接手席 01', role: '底联签验', terminalId: 'T1' },
    { id: 'SEAT-02', name: '接手席 02', role: '过磅复核', terminalId: 'T2' },
    { id: 'SEAT-03', name: '接手席 03', role: '领取回执', terminalId: 'T3' },
    { id: 'SEAT-04', name: '接手席 04', role: '底联签验', terminalId: 'T4' },
    { id: 'SEAT-05', name: '接手席 05', role: '过磅复核', terminalId: 'T5' },
    { id: 'SEAT-06', name: '接手席 06', role: '领取回执', terminalId: 'T6' },
    { id: 'SEAT-07', name: '接手席 07', role: '跨席重试', terminalId: 'T1' },
    { id: 'SEAT-08', name: '接手席 08', role: '同名单核验', terminalId: 'T2' },
    { id: 'SEAT-09', name: '接手席 09', role: '终审修订', terminalId: 'T3' }
  ];

  var endpoints = [
    { id: 'T1', name: '西入口领取端', lon: 120.2000, lat: 33.9000, kind: 'pickup' },
    { id: 'T2', name: '北廊领取端', lon: 120.2080, lat: 33.9125, kind: 'pickup' },
    { id: 'T3', name: '中北领取端', lon: 120.2160, lat: 33.9125, kind: 'pickup' },
    { id: 'T4', name: '东北领取端', lon: 120.2280, lat: 33.9120, kind: 'pickup' },
    { id: 'T5', name: '东港领取端', lon: 120.2310, lat: 33.8940, kind: 'pickup' },
    { id: 'T6', name: '南场领取端', lon: 120.2140, lat: 33.8890, kind: 'pickup' }
  ];

  var stalls = [
    { id: 'ST-A01', name: '青蔬摊', lon: 120.2040, lat: 33.9080, category: '生鲜', color: '#2f9e44' },
    { id: 'ST-A02', name: '海鱼摊', lon: 120.2080, lat: 33.9085, category: '水产', color: '#0b7285' },
    { id: 'ST-A03', name: '鲜果摊', lon: 120.2120, lat: 33.9080, category: '生鲜', color: '#e8590c' },
    { id: 'ST-A04', name: '豆腐摊', lon: 120.2160, lat: 33.9085, category: '豆制品', color: '#f08c00' },
    { id: 'ST-A05', name: '粮杂摊', lon: 120.2200, lat: 33.9080, category: '粮油', color: '#868e96' },
    { id: 'ST-A06', name: '调料摊', lon: 120.2240, lat: 33.9085, category: '调料', color: '#9c36b5' },
    { id: 'ST-B01', name: '蛋品摊', lon: 120.2040, lat: 33.9010, category: '蛋品', color: '#f59f00' },
    { id: 'ST-B02', name: '肉类摊', lon: 120.2080, lat: 33.9015, category: '肉禽', color: '#c92a2a' },
    { id: 'ST-B03', name: '禽肉摊', lon: 120.2120, lat: 33.9010, category: '肉禽', color: '#d9480f' },
    { id: 'ST-B04', name: '干货摊', lon: 120.2160, lat: 33.9015, category: '干货', color: '#a0522d' },
    { id: 'ST-B05', name: '茶摊', lon: 120.2200, lat: 33.9010, category: '茶饮', color: '#2b8a3e' },
    { id: 'ST-B06', name: '花摊', lon: 120.2240, lat: 33.9015, category: '花卉', color: '#ae3ec9' }
  ];

  var carts = [
    { id: 'CART-01', name: '1号过磅摊车', lon: 120.2055, lat: 33.9048, tareKg: 168, capacityBoxes: 24, color: '#d9480f', stallIds: ['ST-A01', 'ST-A02', 'ST-B01', 'ST-B02'] },
    { id: 'CART-02', name: '2号过磅摊车', lon: 120.2095, lat: 33.9045, tareKg: 172, capacityBoxes: 24, color: '#e8590c', stallIds: ['ST-A02', 'ST-A03', 'ST-B02', 'ST-B03'] },
    { id: 'CART-03', name: '3号过磅摊车', lon: 120.2135, lat: 33.9049, tareKg: 165, capacityBoxes: 24, color: '#f08c00', stallIds: ['ST-A03', 'ST-A04', 'ST-B03', 'ST-B04'] },
    { id: 'CART-04', name: '4号过磅摊车', lon: 120.2175, lat: 33.9044, tareKg: 170, capacityBoxes: 24, color: '#1971c2', stallIds: ['ST-A04', 'ST-A05', 'ST-B04', 'ST-B05'] },
    { id: 'CART-05', name: '5号过磅摊车', lon: 120.2215, lat: 33.9048, tareKg: 174, capacityBoxes: 24, color: '#0b7285', stallIds: ['ST-A05', 'ST-A06', 'ST-B05', 'ST-B06'] },
    { id: 'CART-06', name: '6号过磅摊车', lon: 120.2255, lat: 33.9045, tareKg: 169, capacityBoxes: 24, color: '#7048e8', stallIds: ['ST-A06', 'ST-B06', 'ST-B05'] }
  ];

  var sameNameCustomerNames = [
    '陈阿妹', '林建国', '王秀兰', '李桂英', '张顺发', '刘春花', '黄志明', '周玉珍',
    '吴海生', '徐金凤', '孙德贵', '马丽娟', '朱永强', '胡美华', '郭宝山', '何晓燕',
    '高文清', '林淑贞', '罗大伟', '郑巧云', '梁有财', '谢慧敏', '宋长青', '唐月娥',
    '许正豪', '韩雪梅', '冯国平', '邓丽红', '曹建民', '彭玉兰', '曾宪明'
  ];

  var recipientNames = [
    '收件人·陈', '收件人·林', '收件人·王', '收件人·李', '收件人·张', '收件人·刘',
    '收件人·黄', '收件人·周', '收件人·吴', '收件人·徐', '收件人·孙', '收件人·马',
    '收件人·朱', '收件人·胡', '收件人·郭', '收件人·何', '收件人·高', '收件人·罗',
    '收件人·郑', '收件人·梁', '收件人·谢', '收件人·宋', '收件人·唐', '收件人·许'
  ];

  return {
    schema: 'market-map-spec/v1',
    title: '市集地图摊车过磅规范',
    seed: 20261208,
    acceptance: acceptance,
    map: map,
    seats: seats,
    endpoints: endpoints,
    stalls: stalls,
    carts: carts,
    sameNameCustomerNames: sameNameCustomerNames,
    recipientNames: recipientNames
  };
});
