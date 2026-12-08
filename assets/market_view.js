/*
 * market_view.js — 市集地图摊车过磅 Canvas 叠加层（浏览器端，无框架）
 * 复用现有 Geometry 投影变换，把市集摊位、过磅摊车和 6 个领取端画到制图画布上。
 */
(function () {
  'use strict';

  function geometry() {
    if (typeof window !== 'undefined' && window.Geometry) return window.Geometry;
    if (typeof globalThis !== 'undefined' && globalThis.Geometry) return globalThis.Geometry;
    return null;
  }

  function project(t, lon, lat) {
    var G = geometry();
    return G.geoToScreen(t, lon, lat);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function haloText(ctx, text, x, y, color, font, align) {
    ctx.save();
    ctx.font = font;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = 'rgba(255,253,247,0.94)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  function drawMarketZone(ctx, t, L) {
    var e = L.map.extent;
    var corners = [
      [e.lonMin, e.latMin], [e.lonMax, e.latMin],
      [e.lonMax, e.latMax], [e.lonMin, e.latMax]
    ].map(function (p) { return project(t, p[0], p[1]); });
    ctx.save();
    ctx.beginPath();
    corners.forEach(function (q, i) { if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]); });
    ctx.closePath();
    ctx.fillStyle = 'rgba(217,72,15,0.075)';
    ctx.fill();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(217,72,15,0.72)';
    ctx.stroke();
    ctx.setLineDash([]);

    if (L.map.aisle && L.map.aisle.length) {
      ctx.beginPath();
      L.map.aisle.forEach(function (p, i) {
        var q = project(t, p[0], p[1]);
        if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      });
      ctx.strokeStyle = 'rgba(240,140,0,0.34)';
      ctx.lineWidth = 18;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.strokeStyle = 'rgba(179,92,0,0.55)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([10, 8]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function drawStall(ctx, t, stall, ui) {
    var q = project(t, stall.lon, stall.lat);
    var x = q[0], y = q[1];
    ctx.save();
    ctx.shadowColor = 'rgba(16,42,67,.18)';
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 2;
    roundRectPath(ctx, x - 10, y - 8, 20, 15, 3);
    ctx.fillStyle = 'rgba(255,253,247,.96)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = stall.color;
    ctx.stroke();

    ctx.fillStyle = stall.color;
    ctx.fillRect(x - 10, y - 8, 20, 5);
    ctx.fillStyle = 'rgba(255,255,255,.72)';
    for (var i = 0; i < 4; i++) ctx.fillRect(x - 8 + i * 5, y - 8, 2, 5);

    ctx.fillStyle = stall.color;
    ctx.beginPath();
    ctx.arc(x, y + 3.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (ui.labels !== false) {
      haloText(ctx, stall.id + ' ' + stall.name, x, y + 13, '#5f3000',
        'bold 10.5px "Noto Sans CJK SC", "Microsoft YaHei", sans-serif', 'center');
    }
  }

  function drawEndpoint(ctx, t, endpoint, ui, selected) {
    var q = project(t, endpoint.lon, endpoint.lat);
    var x = q[0], y = q[1];
    ctx.save();
    if (selected) {
      ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(25,113,194,.35)'; ctx.lineWidth = 5; ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#1971c2'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 10px "SFMono-Regular", Consolas, monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(endpoint.id.replace('T', ''), x, y + 0.5);
    ctx.restore();
    if (ui.labels !== false) {
      haloText(ctx, endpoint.id + ' ' + endpoint.name, x + 12, y - 10, '#0b4a7a',
        'bold 11px "Noto Sans CJK SC", sans-serif', 'left');
    }
  }

  function drawCart(ctx, t, cart, loadBoxes, ui, selected) {
    var q = project(t, cart.lon, cart.lat);
    var x = q[0], y = q[1];
    ctx.save();
    if (selected) {
      ctx.beginPath(); ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(217,72,15,.42)'; ctx.lineWidth = 6; ctx.stroke();
    }
    ctx.shadowColor = 'rgba(16,42,67,.25)';
    ctx.shadowBlur = 7; ctx.shadowOffsetY = 3;

    ctx.fillStyle = '#343a40';
    ctx.beginPath(); ctx.arc(x - 8, y + 9, 3.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + 8, y + 9, 3.4, 0, Math.PI * 2); ctx.fill();

    roundRectPath(ctx, x - 12, y - 8, 24, 16, 3);
    ctx.fillStyle = cart.color; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.6; ctx.strokeStyle = '#fff'; ctx.stroke();

    ctx.fillStyle = 'rgba(255,244,230,.95)';
    ctx.fillRect(x - 8, y - 4, 16, 8);
    ctx.fillStyle = cart.color;
    for (var i = 0; i < 3; i++) {
      ctx.strokeStyle = cart.color; ctx.lineWidth = 1;
      ctx.strokeRect(x - 7 + i * 5, y - 3, 4, 6);
    }

    ctx.beginPath();
    ctx.moveTo(x + 12, y - 2); ctx.lineTo(x + 18, y - 9);
    ctx.strokeStyle = '#343a40'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
    ctx.restore();

    if (ui.labels !== false) {
      haloText(ctx, cart.name + ' · ' + loadBoxes + '/' + cart.capacityBoxes + '箱',
        x, y - 15, '#7a2e00',
        'bold 11px "Noto Sans CJK SC", sans-serif', 'center');
    }
  }

  function drawCalibrationTag(ctx, t, L, ui) {
    if (!ui || ui.copyScale == null) return;
    var p = L.map.extent;
    var q = project(t, p.lonMin + 0.002, p.latMax - 0.002);
    var text = '透明尺复印缩放 s=' + Number(ui.copyScale).toFixed(4) + '（随纸缩小，坐标按 1/s 还原）';
    ctx.save();
    ctx.font = 'bold 11.5px "Noto Sans CJK SC", sans-serif';
    var w = ctx.measureText(text).width + 18;
    var x = Math.max(8, Math.min((ctx.canvas ? ctx.canvas.width / (window.devicePixelRatio || 1) : 1000) - w - 8, q[0]));
    var y = Math.max(54, q[1]);
    ctx.fillStyle = 'rgba(255,253,247,.95)';
    roundRectPath(ctx, x, y - 13, w, 24, 8);
    ctx.fill();
    ctx.strokeStyle = '#f08c00'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = '#7a4a00';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 9, y - 1);
    ctx.restore();
  }

  function drawOverlay(ctx, t, ledger, ui) {
    if (!ctx || !t || !ledger) return;
    ui = ui || {};
    var selectedId = ui.selectedId || null;
    drawMarketZone(ctx, t, ledger);
    (ledger.stalls || []).forEach(function (s) { drawStall(ctx, t, s, ui); });
    (ledger.endpoints || []).forEach(function (e) {
      drawEndpoint(ctx, t, e, ui, selectedId === e.id);
    });
    var loadById = {};
    (ledger.fullLoadCartSnapshot || []).forEach(function (c) { loadById[c.cartId] = c.loadedBoxes; });
    (ledger.carts || []).forEach(function (c) {
      drawCart(ctx, t, c, loadById[c.id] == null ? c.capacityBoxes : loadById[c.id], ui, selectedId === c.id);
    });
    drawCalibrationTag(ctx, t, ledger, ui);
  }

  function hitTest(t, ledger, x, y) {
    if (!t || !ledger) return null;
    var best = null;
    function consider(entity, kind, radius) {
      var q = project(t, entity.lon, entity.lat);
      var d = Math.hypot(x - q[0], y - q[1]);
      if (d <= radius && (!best || d < best.distance)) {
        best = { kind: kind, id: entity.id, entity: entity, x: q[0], y: q[1], distance: d };
      }
    }
    (ledger.carts || []).forEach(function (c) { consider(c, 'cart', 22); });
    (ledger.endpoints || []).forEach(function (e) { consider(e, 'endpoint', 15); });
    (ledger.stalls || []).forEach(function (s) { consider(s, 'stall', 15); });
    return best;
  }

  window.MarketView = {
    drawOverlay: drawOverlay,
    hitTest: hitTest,
    drawMarketZone: drawMarketZone
  };
})();
