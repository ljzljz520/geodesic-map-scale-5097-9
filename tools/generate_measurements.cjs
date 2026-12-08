#!/usr/bin/env node
/*
 * 生成 data/app_measurements.json —— 图形程序同一套几何/分析内核的“实测结果”快照。
 * 浏览器端的核对面板调用完全相同的 assets/geometry.js 与 assets/analysis.js；
 * tools/verify_distances.py 用独立的 Python 投影/Vincenty 实现复算本文件中的端点地距。
 */
const fs = require('fs');
const path = require('path');
const MM = require('../assets/mapmath.js');
const D = require('../assets/map_data.js');
const G = require('../assets/geometry.js');
const A = require('../assets/analysis.js');

const canonical = G.buildCanonicalMeasurements(D);
const allocation = A.evaluateAllocation(D);
const trackCheck = A.analyzeReturnTracks(D);
const recommendation = A.recommendAllocation(D);

const snapshot = {
  schema: 'scale-ruler-measurements/v1',
  generatedBy: 'tools/generate_measurements.cjs',
  mapMeta: D.meta,
  geodesic: { ellipsoid: 'WGS84', method: 'Vincenty inverse', R_sphere_projection: MM.R_SPHERE },
  canonicalSelection: canonical.selectedRegion,
  canonicalScenarios: canonical.canvasScenarios.map(s => ({
    id: s.id, kind: s.kind, title: s.title, projection: s.projection,
    canvas: s.canvas, selectedRegion: s.selectedRegion,
    ruler: s.ruler,
    transform: { projection: s.transform.projection, k: s.transform.k, a: s.transform.a, b: s.transform.b },
    endpoint1: s.measurement.endpoint1,
    endpoint2: s.measurement.endpoint2,
    groundDistanceM: s.measurement.groundDistanceM,
    screenLengthPx: s.measurement.screenLengthPx,
    projectedLengthM: s.measurement.projectedLengthM,
    midpoint: s.measurement.midpoint,
    scaleFactor: s.measurement.scaleFactor
  })).concat(canonical.sheetScenarios.map(s => ({
    id: s.id, kind: s.kind, title: s.title, stateLabel: s.stateLabel, projection: s.projection,
    sheet: s.sheet, frame: s.frame, bar: s.bar, ruler: s.ruler,
    barCenterInFrame: s.barCenterInFrame,
    transform: { projection: s.transform.projection, k: s.transform.k, a: s.transform.a, b: s.transform.b },
    endpoint1: s.measurement.endpoint1,
    endpoint2: s.measurement.endpoint2,
    groundDistanceM: s.measurement.groundDistanceM,
    screenLengthPx: s.measurement.screenLengthPx,
    projectedLengthM: s.measurement.projectedLengthM,
    midpoint: s.measurement.midpoint,
    scaleFactor: s.measurement.scaleFactor
  }))),
  allocationDefault: allocation,
  trackVerification: trackCheck,
  recommendation: {
    allocation: recommendation.allocation,
    totalTicks: recommendation.totalTicks,
    tradeoffNote: recommendation.tradeoffNote,
    trackCheckAfter: recommendation.trackCheckAfter
  }
};

const out = path.join(__dirname, '..', 'data', 'app_measurements.json');
fs.writeFileSync(out, JSON.stringify(snapshot, null, 2) + '\n');
console.log('wrote', out);
for (const s of snapshot.canonicalScenarios) {
  console.log(
    s.id.padEnd(14),
    'd=' + (s.groundDistanceM / 1000).toFixed(4).padStart(8) + ' km',
    'kpx=' + s.transform.k.toFixed(5),
    'midLat=' + s.midpoint.lat.toFixed(3),
    'scaleK=' + (typeof s.scaleFactor === 'number' ? s.scaleFactor.toFixed(4) : JSON.stringify(s.scaleFactor)),
    'E1=' + s.endpoint1.lon.toFixed(4) + ',' + s.endpoint1.lat.toFixed(4),
    'E2=' + s.endpoint2.lon.toFixed(4) + ',' + s.endpoint2.lat.toFixed(4)
  );
}
console.log('--- track verdict ---');
console.log(trackCheck.verdict.conclusion);
trackCheck.rows.forEach(r => console.log(' ', r.groupId.padEnd(6), 'chord', r.chordKm, 'read', r.readingKm, 'actual', r.actualKm, 'under', r.underestimateKm));
console.log('recommended ticks:', recommendation.totalTicks, JSON.stringify(recommendation.allocation));
