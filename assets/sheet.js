/*
 * sheet.js — 图幅拼版编辑器：固定 1120×792 逻辑图纸，版心内嵌投影地图，
 * 比例尺作为拼版元素参与布局；版心/标尺变化后用标尺端点地距反映畸变变化。
 */
(function () {
  'use strict';
  var MM = window.MapMath;
  var G = window.Geometry;
  var R = window.MapRenderer;

  var SHEET_W = 1120, SHEET_H = 792, BACK_SCALE = 2;

  function SheetEditor(canvas, D) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.D = D;
    this.cv.width = SHEET_W * BACK_SCALE;
    this.cv.height = SHEET_H * BACK_SCALE;

    var canon = D.canonical;
    this.region = G.buildCanonicalMeasurements(D).selectedRegion;
    this.projection = canon.sheet.projection;
    this.frame = { x: canon.sheet.states.normal.frame.x, y: canon.sheet.states.normal.frame.y,
      w: canon.sheet.states.normal.frame.w, h: canon.sheet.states.normal.frame.h };
    this.bar = { x: canon.sheet.states.normal.bar.x, y: canon.sheet.states.normal.bar.y,
      len: canon.sheet.states.normal.bar.len };
    this.preset = 'normal';
    this.drag = null;
    this.hoverBar = false;
    this.onChange = null;

    this._bind();
    this.render();
  }

  SheetEditor.prototype.transform = function () {
    return G.fitFrameTransform(this.projection, this.region, this.frame, this.D.canonical.sheet.padding);
  };

  SheetEditor.prototype.ruler = function () { return G.rulerFromBar(this.bar); };

  SheetEditor.prototype.measurement = function () {
    return G.measureRuler(this.transform(), this.ruler());
  };

  SheetEditor.prototype.toLogical = function (e) {
    var rect = this.cv.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (SHEET_W / rect.width),
      y: (e.clientY - rect.top) * (SHEET_H / rect.height)
    };
  };

  SheetEditor.prototype._barHit = function (x, y) {
    var r = this.ruler();
    var dx = r.x2 - r.x1, dy = r.y2 - r.y1;
    var L2 = dx * dx + dy * dy || 1;
    var t = ((x - r.x1) * dx + (y - r.y1) * dy) / L2;
    if (t < -0.08 || t > 1.08) return false;
    var px = r.x1 + dx * Math.max(0, Math.min(1, t));
    var py = r.y1 + dy * Math.max(0, Math.min(1, t));
    return Math.hypot(x - px, y - py) <= 14;
  };

  SheetEditor.prototype._bind = function () {
    var self = this;
    this.cv.addEventListener('pointerdown', function (e) {
      var p = self.toLogical(e);
      if (self._barHit(p.x, p.y)) {
        self.drag = { dx: p.x - self.bar.x, dy: p.y - self.bar.y, moved: false };
        self.cv.setPointerCapture(e.pointerId);
        self.cv.classList.add('bar-hover');
      }
    });
    this.cv.addEventListener('pointermove', function (e) {
      var p = self.toLogical(e);
      if (self.drag) {
        self.bar.x = Math.round(Math.max(0, Math.min(SHEET_W - self.bar.len, p.x - self.drag.dx)));
        self.bar.y = Math.round(Math.max(0, Math.min(SHEET_H - 12, p.y - self.drag.dy)));
        self.drag.moved = true;
        self.preset = 'custom';
        self.render();
        if (self.onChange) self.onChange();
      } else {
        var hit = self._barHit(p.x, p.y);
        if (hit !== self.hoverBar) {
          self.hoverBar = hit;
          self.cv.classList.toggle('bar-hover', hit);
        }
      }
    });
    function endDrag() {
      if (self.drag) { self.drag = null; self.cv.classList.remove('bar-hover'); if (self.onChange) self.onChange(); }
    }
    this.cv.addEventListener('pointerup', endDrag);
    this.cv.addEventListener('pointercancel', endDrag);
  };

  SheetEditor.prototype.applyPreset = function (key) {
    var st = this.D.canonical.sheet.states[key];
    if (!st) return;
    this.frame = { x: st.frame.x, y: st.frame.y, w: st.frame.w, h: st.frame.h };
    this.bar = { x: st.bar.x, y: st.bar.y, len: st.bar.len };
    this.projection = this.D.canonical.sheet.projection;
    this.preset = key;
    this.render();
    if (this.onChange) this.onChange();
  };

  SheetEditor.prototype.setProjection = function (pid) {
    this.projection = pid;
    this.preset = 'custom';
    this.render();
    if (this.onChange) this.onChange();
  };

  SheetEditor.prototype.setFrameField = function (field, value) {
    var f = this.frame;
    if (field === 'w') f.w = Math.max(240, Math.min(SHEET_W - f.x, value));
    if (field === 'h') f.h = Math.max(240, Math.min(SHEET_H - f.y, value));
    if (field === 'x') f.x = Math.max(0, Math.min(SHEET_W - f.w, value));
    if (field === 'y') f.y = Math.max(0, Math.min(SHEET_H - f.h, value));
    this.preset = 'custom';
    this.render();
    if (this.onChange) this.onChange();
  };

  SheetEditor.prototype.setBarField = function (field, value) {
    if (field === 'x') this.bar.x = Math.max(0, Math.min(SHEET_W - this.bar.len, value));
    if (field === 'y') this.bar.y = Math.max(0, Math.min(SHEET_H - 12, value));
    if (field === 'len') this.bar.len = Math.max(80, Math.min(320, value));
    this.preset = 'custom';
    this.render();
    if (this.onChange) this.onChange();
  };

  SheetEditor.prototype.render = function () {
    var ctx = this.ctx, D = this.D;
    ctx.setTransform(BACK_SCALE, 0, 0, BACK_SCALE, 0, 0);
    ctx.clearRect(0, 0, SHEET_W, SHEET_H);

    // 图纸底 + 阴影
    ctx.save();
    ctx.shadowColor = 'rgba(16,42,67,0.25)';
    ctx.shadowBlur = 26; ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#fffdf7';
    roundRect(ctx, 0, 0, SHEET_W, SHEET_H, 10);
    ctx.fill();
    ctx.restore();

    // 图名与说明
    ctx.fillStyle = '#102a43';
    ctx.font = 'bold 27px "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText('青岚海岸跨纬度底图 · 山谷步道当日成图', 56, 48);
    ctx.font = '12.5px "Noto Sans CJK SC", sans-serif';
    ctx.fillStyle = '#627d98';
    var projName = MM.getProjection(this.projection).name;
    ctx.fillText('绘制区域 22.16°–45.78°N（跨纬度海岸带）｜投影：' + projName +
      '｜封桥当日版本｜比例尺为图幅拼版元素，端点地距按 WGS84 Vincenty 独立核对', 56, 72);

    var t = this.transform();
    var f = this.frame;

    // 版心内地图（裁剪）
    ctx.save();
    roundRect(ctx, f.x, f.y, f.w, f.h, 2);
    ctx.clip();
    R.drawMapLayers(ctx, D, t, { x: 0, y: 0, w: SHEET_W, h: SHEET_H }, { showTracks: false });
    // 版心内淡色坐标注记边框感
    ctx.restore();

    // 版心边框 + 外饰线
    ctx.strokeStyle = '#102a43'; ctx.lineWidth = 2.4;
    ctx.strokeRect(f.x, f.y, f.w, f.h);
    ctx.strokeStyle = '#102a43'; ctx.lineWidth = 1;
    ctx.strokeRect(f.x - 7, f.y - 7, f.w + 14, f.h + 14);
    // 角部十字
    ctx.strokeStyle = '#102a43'; ctx.lineWidth = 1.6;
    [[f.x, f.y], [f.x + f.w, f.y], [f.x, f.y + f.h], [f.x + f.w, f.y + f.h]].forEach(function (c) {
      ctx.beginPath(); ctx.moveTo(c[0] - 10, c[1]); ctx.lineTo(c[0] + 10, c[1]);
      ctx.moveTo(c[0], c[1] - 10); ctx.lineTo(c[0], c[1] + 10); ctx.stroke();
    });

    this._drawNorthArrow(ctx, f);
    this._drawLegend(ctx);
    this._drawScaleBar(ctx, t);
  };

  SheetEditor.prototype._drawNorthArrow = function (ctx, f) {
    var nx = f.x + f.w - 44, ny = f.y + 46;
    ctx.save();
    ctx.beginPath(); ctx.arc(nx, ny, 20, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,253,247,0.92)'; ctx.fill();
    ctx.strokeStyle = '#102a43'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(nx, ny - 14); ctx.lineTo(nx + 6, ny + 8); ctx.lineTo(nx, ny + 4); ctx.lineTo(nx - 6, ny + 8);
    ctx.closePath();
    ctx.fillStyle = '#102a43'; ctx.fill();
    ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#102a43';
    ctx.fillText('N', nx, ny - 24);
    ctx.restore();
  };

  SheetEditor.prototype._drawLegend = function (ctx) {
    var x = 56, y = 700, w = 640, h = 70;
    ctx.save();
    ctx.fillStyle = 'rgba(255,253,247,0.96)';
    ctx.strokeStyle = '#bcccdc'; ctx.lineWidth = 1;
    roundRect(ctx, x, y, w, h, 8); ctx.fill(); ctx.stroke();
    ctx.font = 'bold 13px "Noto Sans CJK SC", sans-serif';
    ctx.fillStyle = '#102a43'; ctx.textAlign = 'left';
    ctx.fillText('图例', x + 14, y + 22);
    var items = [
      { c: '#343a40', dash: null, label: '山谷步道主线' },
      { c: '#e03131', dash: [10, 6], label: '封桥下游绕行线' },
      { c: '#0ca678', dash: null, label: '海岸栈道' },
      { c: '#e03131', dot: true, label: '封闭观澜桥' }
    ];
    items.forEach(function (it, i) {
      var ix = x + 78 + i * 148, iy = y + 30;
      if (it.dot) {
        ctx.beginPath(); ctx.arc(ix + 12, iy, 7, 0, Math.PI * 2);
        ctx.fillStyle = it.c; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      } else {
        ctx.beginPath(); ctx.moveTo(ix, iy); ctx.lineTo(ix + 30, iy);
        ctx.strokeStyle = it.c; ctx.lineWidth = 3.4;
        if (it.dash) ctx.setLineDash(it.dash);
        ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.font = '12px "Noto Sans CJK SC", sans-serif';
      ctx.fillStyle = '#243b53';
      ctx.fillText(it.label, ix + 38, iy + 4);
    });
    ctx.font = '11px "Noto Sans CJK SC", sans-serif';
    ctx.fillStyle = '#627d98';
    ctx.fillText('图号：QLC-COAST-2026-1208　｜　 datum: WGS84　｜　 比例尺端点地距见右侧核对面板', x + 14, y + 58);
    ctx.restore();
  };

  SheetEditor.prototype._drawScaleBar = function (ctx, t) {
    var r = this.ruler();
    var m = R.drawRuler(ctx, t, r, {});
    var mx = (r.x1 + r.x2) / 2;
    var my = r.y1;
    var txt = '标尺端点地距 ' + MM.formatKm(m.groundDistanceM, 2) +
      '　中点 ' + m.midpoint.lat.toFixed(2) + '°N　畸变系数 ' +
      (typeof m.scaleFactor === 'number' ? m.scaleFactor.toFixed(3) : m.scaleFactor.k.toFixed(3));
    ctx.save();
    ctx.font = 'bold 12px "Noto Sans CJK SC", Consolas, monospace';
    var tw = ctx.measureText(txt).width;
    var bx = Math.max(8, Math.min(SHEET_W - tw - 24, mx - tw / 2 - 10));
    var by = my + 26;
    ctx.fillStyle = 'rgba(255,253,247,0.94)';
    roundRect(ctx, bx, by - 15, tw + 20, 24, 7); ctx.fill();
    ctx.strokeStyle = '#f08c00'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = '#7a4a00'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, bx + 10, by - 3);
    ctx.restore();
  };

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  window.SheetEditor = SheetEditor;
  window.SHEET_SIZE = { W: SHEET_W, H: SHEET_H };
})();
