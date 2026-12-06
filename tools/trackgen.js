/* trackgen.js — DLUT 操场轨迹生成器（浏览器 + Node 通用）
 *
 * 几何：标准跑道 = 两条直道 + 两个半圆，L = 2S + 2πR，S/R 固定为 2.29316
 * 内场：105×68 足球场。切弯 = 跑到圆弧起点→贴着足球场边线走直角绕过去→对面直道上道
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrackGen = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEG = Math.PI / 180;
  const L_OVER_R = 4.58632 + 2 * Math.PI;   // 10.86955 : 跑道长度 / 弯道半径
  const A_OVER_R = 42.195 / 36.80;          // 1.14660  : 半个直道 / 半径
  const E_OVER_R = 34.0 / 36.80;            // 0.92391  : 内场半宽 / 半径
  const N_OVER_R = 52.0 / 36.80;            // 1.41304  : 内场半长 / 半径

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gauss(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function metersPerDeg(lat) {
    const r = lat * DEG;
    return {
      lat: 111132.92 - 559.82 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r),
      lon: 111320.0 * Math.cos(r)
    };
  }

  function geom(trackLen) {
    const R = trackLen / L_OVER_R;
    return { R: R, A: A_OVER_R * R, E: E_OVER_R * R, NP: N_OVER_R * R };
  }

  /* ---------- 本地坐标 (e=横向, n=纵向) 铺路径，每点 [e, n, kind] ---------- */

  function line(out, e0, n0, e1, n1, step, kind) {
    const d = Math.hypot(e1 - e0, n1 - n0);
    const k = Math.max(1, Math.round(d / step));
    for (let i = 0; i <= k; i++) out.push([e0 + (e1 - e0) * i / k, n0 + (n1 - n0) * i / k, kind]);
  }

  function arc(out, ce, cn, r, a0, a1, step, kind) {
    const k = Math.max(2, Math.round(Math.abs(a1 - a0) * r / step));
    for (let i = 0; i <= k; i++) {
      const a = a0 + (a1 - a0) * i / k;
      out.push([ce + r * Math.cos(a), cn + r * Math.sin(a), kind]);
    }
  }

  // 切弯：贴着内场边线走直角绕过去。
  //   s   = +1 北端 / -1 南端
  //   dir = +1 由东向西 / -1 由西向东（北端跑完在东侧，南端跑完在西侧）
  function cutEnd(out, g, s, dir, step) {
    const inner = dir * g.E, outer = -dir * g.E;
    const pts = [[dir * g.R, s * g.A], [inner, s * g.A]];
    if (g.NP - g.A > 1) pts.push([inner, s * g.NP], [outer, s * g.NP], [outer, s * g.A]);
    pts.push([-dir * g.R, s * g.A]);
    for (let i = 0; i < pts.length - 1; i++) {
      line(out, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], step, 'c');
    }
  }

  function lap(out, g, northCut, southCut, step) {
    line(out, g.R, -g.A, g.R, g.A, step, 's');                   // 东直道
    if (northCut) cutEnd(out, g, +1, +1, step);
    else arc(out, 0, g.A, g.R, 0, Math.PI, step, 's');            // 北弯道
    line(out, -g.R, g.A, -g.R, -g.A, step, 's');                  // 西直道
    if (southCut) cutEnd(out, g, -1, -1, step);
    else arc(out, 0, -g.A, g.R, Math.PI, 2 * Math.PI, step, 's'); // 南弯道
  }

  function dedupe(pts) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i], q = out[out.length - 1];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) out.push(p);
    }
    return out;
  }

  // 滑动平均：把直角磨成小圆角（真人不会走出刀切一样的折角）
  function smooth(pts, win) {
    const n = pts.length, h = win >> 1, out = new Array(n);
    for (let i = 0; i < n; i++) {
      let se = 0, sn = 0, c = 0;
      for (let k = -h; k <= h; k++) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        se += pts[j][0]; sn += pts[j][1]; c++;
      }
      out[i] = [se / c, sn / c];
    }
    return out;
  }

  function resample(pts, step) {
    const out = [pts[0]];
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc >= step) { out.push(pts[i]); acc = 0; }
    }
    const last = pts[pts.length - 1], tail = out[out.length - 1];
    if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > 0.3) out.push(last);
    return out;
  }

  // 低频抖动：像 GPS 那样连贯地飘，不是白噪声
  function jitter(pts, sigma, rng) {
    if (sigma <= 0) return pts;
    const n = pts.length, a = 0.86;
    const we = new Array(n), wn = new Array(n);
    let se = 0, sn = 0, ve = 0, vn = 0;
    for (let i = 0; i < n; i++) {
      se = a * se + (1 - a) * gauss(rng);
      sn = a * sn + (1 - a) * gauss(rng);
      we[i] = se; wn[i] = sn;
      ve += se * se; vn += sn * sn;
    }
    const de = Math.sqrt(ve / n) || 1, dn = Math.sqrt(vn / n) || 1;
    return pts.map(function (p, i) {
      return [p[0] + sigma * we[i] / de, p[1] + sigma * wn[i] / dn];
    });
  }

  function cumDist(pts) {
    const c = new Array(pts.length);
    c[0] = 0;
    for (let i = 1; i < pts.length; i++) {
      c[i] = c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    return c;
  }

  function slice(pts, cum, from, len) {
    const to = from + len;
    const interp = function (s) {
      for (let i = 1; i < pts.length; i++) {
        if (cum[i] >= s) {
          const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
          return [
            pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
            pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
            pts[i][2]
          ];
        }
      }
      return pts[pts.length - 1];
    };
    const out = [interp(from)];
    for (let i = 0; i < pts.length; i++) {
      if (cum[i] > from && cum[i] < to) out.push(pts[i]);
    }
    out.push(interp(to));
    return out;
  }

  function countCuts(pts) {
    let n = 0, prev = '';
    for (let i = 0; i < pts.length; i++) {
      if (pts[i][2] === 'c' && prev !== 'c') n++;
      prev = pts[i][2];
    }
    return n;
  }

  function toLatLon(pts, lat0, lon0, bearing) {
    const md = metersPerDeg(lat0);
    const b = bearing * DEG;
    const ue = Math.sin(b), un = Math.cos(b);
    const ve = un, vn = -ue;
    return pts.map(function (p) {
      const e = p[0] * ve + p[1] * ue;
      const n = p[0] * vn + p[1] * un;
      return [lat0 + n / md.lat, lon0 + e / md.lon];
    });
  }

  function haversineSum(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) {
      const la1 = pts[i - 1][0] * DEG, la2 = pts[i][0] * DEG;
      const dla = la2 - la1, dlo = (pts[i][1] - pts[i - 1][1]) * DEG;
      const h = Math.sin(dla / 2) * Math.sin(dla / 2) +
        Math.cos(la1) * Math.cos(la2) * Math.sin(dlo / 2) * Math.sin(dlo / 2);
      d += 2 * 6371008.8 * Math.asin(Math.sqrt(h));
    }
    return d;
  }

  /* ---------- 带出入口的模式 ---------- */

  function distM(a, b) {
    const la1 = a[0] * DEG, la2 = b[0] * DEG;
    const dla = la2 - la1, dlo = (b[1] - a[1]) * DEG;
    const h = Math.sin(dla / 2) * Math.sin(dla / 2) +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dlo / 2) * Math.sin(dlo / 2);
    return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
  }

  // 经纬 -> 跑道坐标系 (e 横向, n 纵向)
  function toLocal(lat, lon, lat0, lon0, bearing) {
    const md = metersPerDeg(lat0);
    const de = (lon - lon0) * md.lon;
    const dn = (lat - lat0) * md.lat;
    const b = bearing * DEG;
    const ue = Math.sin(b), un = Math.cos(b);
    return { e: de * un - dn * ue, n: de * ue + dn * un };
  }

  function localToLatLon(e, n, lat0, lon0, bearing) {
    const md = metersPerDeg(lat0);
    const b = bearing * DEG;
    const ue = Math.sin(b), un = Math.cos(b);
    const ve = un, vn = -ue;
    return [lat0 + (e * vn + n * un) / md.lat, lon0 + (e * ve + n * ue) / md.lon];
  }

  // 跑到上离某个点最近的位置（1 m 采样够用了）
  function nearestOnOval(lat, lon, lat0, lon0, bearing, g) {
    const p = toLocal(lat, lon, lat0, lon0, bearing);
    let best = null, bestD = Infinity;
    const N = 720;
    for (let i = 0; i < N; i++) {
      const s = i / N * (4 * g.A + 2 * Math.PI * g.R);
      let e, n;
      if (s < 2 * g.A) { e = g.R; n = -g.A + s; }
      else if (s < 2 * g.A + Math.PI * g.R) { const k = (s - 2 * g.A) / g.R; e = g.R * Math.cos(k); n = g.A + g.R * Math.sin(k); }
      else if (s < 4 * g.A + Math.PI * g.R) { e = -g.R; n = g.A - (s - 2 * g.A - Math.PI * g.R); }
      else { const k = Math.PI + (s - 4 * g.A - Math.PI * g.R) / g.R; e = g.R * Math.cos(k); n = -g.A + g.R * Math.sin(k); }
      const dd = (e - p.e) * (e - p.e) + (n - p.n) * (n - p.n);
      if (dd < bestD) { bestD = dd; best = { e: e, n: n, s: s }; }
    }
    return best;
  }

  // 闭合环的滑动平均（绕圈取窗口，接缝处不会有折角）
  function smoothClosed(pts, win) {
    const n = pts.length, h = win >> 1, out = new Array(n);
    for (let i = 0; i < n; i++) {
      let se = 0, sn = 0, c = 0;
      for (let k = -h; k <= h; k++) {
        const j = ((i + k) % n + n) % n;
        se += pts[j][0]; sn += pts[j][1]; c++;
      }
      out[i] = [se / c, sn / c];
    }
    return out;
  }

  function loopLength(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    d += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
    return d;
  }

  // 按弧长重采样一个闭合环（不重复首点）
  function resampleLoop(pts, step) {
    const n = pts.length, out = [pts[0]];
    let acc = 0;
    for (let i = 1; i <= n; i++) {
      const a = pts[i - 1], b = pts[i % n];
      acc += Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (acc >= step) { out.push(b); acc = 0; }
    }
    return out;
  }

  // 跑道中心线上参数 s 处的点 / 单位切向
  function ovalPointAt(s, g) {
    const per = 4 * g.A + 2 * Math.PI * g.R;
    s = ((s % per) + per) % per;
    if (s < 2 * g.A) return [g.R, -g.A + s];
    if (s < 2 * g.A + Math.PI * g.R) {
      const k = (s - 2 * g.A) / g.R;
      return [g.R * Math.cos(k), g.A + g.R * Math.sin(k)];
    }
    if (s < 4 * g.A + Math.PI * g.R) return [-g.R, g.A - (s - 2 * g.A - Math.PI * g.R)];
    const k = Math.PI + (s - 4 * g.A - Math.PI * g.R) / g.R;
    return [g.R * Math.cos(k), -g.A + g.R * Math.sin(k)];
  }

  function ovalTangentAt(s, g) {
    const a = ovalPointAt(s - 0.5, g), b = ovalPointAt(s + 0.5, g);
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L];
  }

  // 三次 Hermite：从 p0 沿 m0 方向出去，到 p1 时正好顺着 m1 方向 —— 用来做"并道"
  function hermite(p0, p1, m0, m1, n) {
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      out.push([
        h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
        h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1]
      ]);
    }
    return out;
  }

  function pathLen(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return d;
  }

  function pushLine(out, e0, n0, e1, n1, step) {
    const d = Math.hypot(e1 - e0, n1 - n0);
    const k = Math.max(1, Math.round(d / step));
    for (let i = 1; i <= k; i++) out.push([e0 + (e1 - e0) * i / k, n0 + (n1 - n0) * i / k]);
  }

  function pushArc(out, ce, cn, r, a0, a1, step) {
    const k = Math.max(2, Math.round(Math.abs(a1 - a0) * r / step));
    for (let i = 1; i <= k; i++) {
      const a = a0 + (a1 - a0) * i / k;
      out.push([ce + r * Math.cos(a), cn + r * Math.sin(a)]);
    }
  }

  // 南端：(-R,-A) -> (R,-A)，cut=true 走贴球场边的直角
  function pushSouth(out, g, cut) {
    if (!cut) { pushArc(out, 0, -g.A, g.R, Math.PI, 2 * Math.PI, 1.0); return; }
    pushLine(out, -g.R, -g.A, -g.E, -g.NP, 1.0);   // 斜着切进球场西南角
    pushLine(out, -g.E, -g.NP, g.E, -g.NP, 1.0);   // 沿端线往东
    pushLine(out, g.E, -g.NP, g.R, -g.A, 1.0);     // 斜着回到跑道
  }

  // 北端：(R,A) -> (-R,A)
  function pushNorth(out, g, cut) {
    if (!cut) { pushArc(out, 0, g.A, g.R, 0, Math.PI, 1.0); return; }
    pushLine(out, g.R, g.A, g.E, g.NP, 1.0);       // 斜着切进球场东北角
    pushLine(out, g.E, g.NP, -g.E, g.NP, 1.0);     // 沿端线往西
    pushLine(out, -g.E, g.NP, -g.R, g.A, 1.0);     // 斜着回到跑道
  }

  /**
   * 门口 → 往南走、逐渐靠到车道 1 → 绕 n 圈
   * → 最后一圈在东直道尽头切掉北弯 → 走到足球场东北角 → 沿端线往西 → 偏北拐回门口
   */
  function genGateTrace(o) {
    const lat0 = o.lat, lon0 = o.lon, bearing = o.bearing || 0;
    const trackLen = o.trackLen || 400;
    const target = o.target || 3000;
    const jitterM = o.jitter == null ? 0.35 : o.jitter;
    const g = geom(trackLen);
    const baseSeed = ((o.seed || 1) * 2654435761) >>> 0;
    const R = g.R, A = g.A, E = g.E, NP = g.NP;

    const gp = toLocal(o.gate.lat, o.gate.lon, lat0, lon0, bearing);
    const G = [gp.e, gp.n];
    // 出口可以和入口不是同一个门
    const gp2 = o.gate2 ? toLocal(o.gate2.lat, o.gate2.lon, lat0, lon0, bearing) : gp;
    const G2 = [gp2.e, gp2.n];

    // 入口落点：西直道往南 nA 米处
    const nA = o.entryN == null ? 10 : o.entryN;
    const AP = [-R, nA];

    // 入口：两端切线都朝南 —— 进门先直着往南走，再横向挪到车道 1
    const eLen = Math.max(12, Math.hypot(AP[0] - G[0], AP[1] - G[1]));
    const entry = hermite(G, AP, [0, -eLen], [0, -eLen], 26);

    // 出口：东直道尽头 → 球场东北角 → 沿端线往西 → 偏北弯回门口
    const exitPath = [];
    pushLine(exitPath, R, A, E, NP, 1.0);          // 东直道尽头斜切到球场东北角
    pushLine(exitPath, E, NP, -E, NP, 1.0);        // 沿端线往西
    const dxo = G2[0] - (-E), dyo = G2[1] - NP;
    const dOut = Math.hypot(dxo, dyo) || 1;
    const tail = hermite([-E, NP], G2, [-dOut, 0], [0, dOut * 0.8], 18);
    for (let i = 1; i < tail.length; i++) exitPath.push(tail[i]);
    const exitLen = pathLen([[R, A]].concat(exitPath));

    function build(cycles, cuts, withNoise) {
      const rng = mulberry32((baseSeed + cycles * 131 + cuts * 7919) >>> 0);
      const ends = [];
      for (let i = 0; i < cycles; i++) { ends.push('S' + i); ends.push('N' + i); }
      ends.push('SP');
      for (let i = ends.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = ends[i]; ends[i] = ends[j]; ends[j] = t;
      }
      const cutSet = {};
      for (let i = 0; i < cuts && i < ends.length; i++) cutSet[ends[i]] = true;

      const pts = entry.slice();
      pushLine(pts, -R, nA, -R, -A, 1.0);
      for (let i = 0; i < cycles; i++) {
        pushSouth(pts, g, !!cutSet['S' + i]);
        pushLine(pts, R, -A, R, A, 1.0);
        pushNorth(pts, g, !!cutSet['N' + i]);
        pushLine(pts, -R, A, -R, nA, 1.0);
        if (i < cycles - 1) pushLine(pts, -R, nA, -R, -A, 1.0);
      }
      pushLine(pts, -R, nA, -R, -A, 1.0);
      pushSouth(pts, g, !!cutSet['SP']);
      pushLine(pts, R, -A, R, A, 1.0);
      for (let i = 0; i < exitPath.length; i++) pts.push(exitPath[i]);

      if (!withNoise) return { pts: pts, total: pathLen(pts) };

      const clean = resample(smooth(pts, 5), 2.0);
      const noisy = jitter(clean, jitterM, rng);
      noisy[0] = pts[0];
      noisy[noisy.length - 1] = pts[pts.length - 1];
      const ll = toLatLon(noisy, lat0, lon0, bearing);
      return {
        pts: ll,
        total: haversineSum(ll),
        points: ll,
        cuts: cuts,
        laps: cycles,
        door: (pathLen(entry) + exitLen),
        cutsAvail: ends.length,
        gap: distM(ll[0], ll[ll.length - 1])
      };
    }

    // 圈数：取「不切弯也够长」的最小圈数
    let cycles = 1;
    for (let c = 1; c <= 12; c++) {
      cycles = c;
      if (build(c, 0, false).total >= target) break;
    }
    const raw0 = build(cycles, 0, false).total;
    const k0 = Math.max(0, Math.round((raw0 - target) / 25));

    let best = null;
    for (let k = Math.max(0, k0 - 2); k <= Math.min(2 * cycles + 1, k0 + 2); k++) {
      const r = build(cycles, k, true);
      if (!best) { best = r; continue; }
      const over = r.total - target, bOver = best.total - target;
      if (over >= -4 && (bOver < -4 || over < bOver)) best = r;
      if (best.total >= target - 4 && best.total - target < 4) break;
    }
    return best;
  }

  /* ---------- 主入口 ---------- */

  function genTrace(o) {
    o = o || {};
    if (o.gate) return genGateTrace(o);
    const lat0 = o.lat, lon0 = o.lon, bearing = o.bearing || 0;
    const trackLen = o.trackLen || 400;
    const target = o.target || 2000;
    const cutProb = o.cutProb == null ? 0.5 : o.cutProb;
    const jitterM = o.jitter == null ? 0.4 : o.jitter;
    const maxGap = o.maxGap == null ? 70 : o.maxGap;
    const g = geom(trackLen);

    const nLaps = Math.max(3, Math.ceil((target + trackLen) / (trackLen * 0.85)) + 1);

    let best = null, bestScore = Infinity;
    const attempts = o.attempts || 90;
    for (let att = 0; att < attempts; att++) {
      const rng = mulberry32(((o.seed || 1) * 7919 + att * 104729) >>> 0);
      const local = [];
      for (let i = 0; i < nLaps; i++) {
        lap(local, g, rng() < cutProb, rng() < cutProb, 1.0);
      }
      const cum = cumDist(local);
      // 起点放在直道上（真人不会从弯道中间或草地起步）
      const s0 = o.startPhase != null ? o.startPhase : 10 + rng() * (2 * g.A - 20);
      if (cum[cum.length - 1] < s0 + target * 1.08 + 10) continue;

      // 圆角平滑会让路径变短，迭代补偿回目标长度
      let need = target, part = null, clean = null, cuts = 0;
      for (let pass = 0; pass < 5; pass++) {
        part = slice(local, cum, s0, need);
        const flat = part.map(function (p) { return [p[0], p[1]]; });
        clean = resample(smooth(dedupe(flat), 5), 2.0);
        const L = cumDist(clean)[clean.length - 1];
        if (Math.abs(L - target) < 1.5) break;
        need *= target / L;
        if (s0 + need > cum[cum.length - 1] - 5) { need = cum[cum.length - 1] - s0 - 5; }
      }
      cuts = countCuts(part);

      const noisy = jitter(clean, jitterM, rng);
      const ll = toLatLon(noisy, lat0, lon0, bearing);
      const gap = haversineSum([ll[0], ll[ll.length - 1]]);
      if (gap > 250) continue;

      // 分数：首尾要近，切弯次数要贴近「切弯概率」暗示的频率
      const expCuts = cutProb * 2 * Math.max(1, Math.round(target / trackLen));
      const score = gap * 0.7 + Math.abs(cuts - expCuts) * 10;
      if (score < bestScore) {
        bestScore = score;
        best = { points: ll, total: haversineSum(ll), gap: gap, cuts: cuts, att: att };
      }
      if (bestScore < 28) break;
    }
    if (!best) return null;
    best.total = haversineSum(best.points);
    return best;
  }

  function toKML(points, name) {
    const coords = points.map(function (p) {
      return p[1].toFixed(7) + ',' + p[0].toFixed(7) + ',0';
    }).join(' ');
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">',
      '<Document>',
      '\t<name>' + (name || 'track') + '</name>',
      '\t<Style id="track"><LineStyle><color>ff2dc0fb</color><width>5</width></LineStyle></Style>',
      '\t<Placemark>',
      '\t\t<name>' + (name || 'track') + '</name>',
      '\t\t<styleUrl>#track</styleUrl>',
      '\t\t<LineString>',
      '\t\t\t<tessellate>1</tessellate>',
      '\t\t\t<altitudeMode>clampToGround</altitudeMode>',
      '\t\t\t<coordinates>',
      '\t\t\t\t' + coords,
      '\t\t\t</coordinates>',
      '\t\t</LineString>',
      '\t</Placemark>',
      '</Document>',
      '</kml>',
      ''
    ].join('\n');
  }

  return {
    geom: geom,
    metersPerDeg: metersPerDeg,
    genTrace: genTrace,
    genGateTrace: genGateTrace,
    toKML: toKML,
    haversineSum: haversineSum,
    mulberry32: mulberry32,
    distM: distM,
    toLocal: toLocal,
    localToLatLon: localToLatLon,
    nearestOnOval: nearestOnOval,
    _dbg: {
      lap: lap, smooth: smooth, resample: resample, slice: slice,
      cumDist: cumDist, dedupe: dedupe, toLatLon: toLatLon, countCuts: countCuts
    }
  };
});
