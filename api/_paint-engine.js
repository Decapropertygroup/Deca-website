/* Deca exterior painting engine, website copy. GENERATED from the internal paint-engine.js by
   build-website-engine.py: edit that, not this. Holds no rates. They come from the DECA_PAINT_MODEL
   environment variable, passed in as R. */
'use strict';


const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// faces: [{ len, h, on, boomOK, access }] len = roof-line (gutter) length of the face in m, h = gutter height
// above the ground in front of it, boomOK = the 3D model found level, clear ground in front (false = no),
// access = a manual choice ('ladder' | 'boom' | 'scaffold' | 'rope') that overrides the rule.
// opts: { eave, roofArea, pitch, handrail, glazing }
function accessFor(f, R) {
  if (['ladder', 'boom', 'scaffold', 'rope'].includes(f.access)) return f.access;
  const h = Number(f.h) || 0;
  if (h <= R.ladderMax) return 'ladder';
  if (h > R.boomMax) return 'rope';
  return f.boomOK === false ? 'scaffold' : 'boom';
}
function takeoff(faces, opts, R) {
  const e = clamp(Number(opts.eave) || 0, 0, 1.5);
  const glass = R.glazing[opts.glazing] ?? 0;
  const live = faces.filter((f) => f && f.on !== false && f.len > 0);
  const all = live.reduce((s, f) => s + f.len, 0);
  // the outline is the roof line; walls sit one eave inside it. An orthogonal outline offset inward
  // by e loses 8e of perimeter whatever its shape (convex corners minus concave corners is always 4).
  const k = all > 0 ? Math.max(0, all - 8 * e) / all : 1;
  const q = {
    perimeter: all, wallPerimeter: 0, wallLow: 0, wallMid: 0, wallHigh: 0, rope: 0, ropeFaces: 0,
    gutterLow: 0, gutterHigh: 0, eaveLow: 0, eaveHigh: 0, maxH: 0, boomFaceLen: 0, scaffFaceLen: 0, scaffArea: 0, faces: 0, glazing: glass,
  };
  for (const f of live) {
    const h = clamp(Number(f.h) || 0, 0, 120), wl = f.len * k;
    q.faces++;
    q.wallPerimeter += wl;
    q.maxH = Math.max(q.maxH, h);
    const acc = accessFor(f, R);
    f.accessUsed = acc;
    if (acc === 'rope') { // the whole face by rope; its edge (parapet or gutter) is in the rope rate
      q.rope += wl * h * (1 - glass); q.ropeFaces++;
      continue;
    }
    q.wallLow += wl * Math.min(h, 3) * (1 - glass);
    q.wallMid += wl * clamp(h - 3, 0, 3) * (1 - glass);
    q.wallHigh += wl * Math.max(h - 6, 0) * (1 - glass);
    if (acc === 'boom') q.boomFaceLen += f.len;
    // scaffold runs the face, 5% more for the returns round the corners, and a lift above the gutter for the edge protection
    if (acc === 'scaffold') { q.scaffFaceLen += f.len; q.scaffArea += f.len * 1.05 * (h + 1); }
    const low = h <= R.lowEdge;
    if (low) { q.gutterLow += f.len; q.eaveLow += f.len * e; } else { q.gutterHigh += f.len; q.eaveHigh += f.len * e; }
  }
  q.wall = q.wallLow + q.wallMid + q.wallHigh;
  q.gutter = q.gutterLow + q.gutterHigh;
  q.eave = q.eaveLow + q.eaveHigh;
  q.roofPlan = clamp(Number(opts.roofArea) || 0, 0, 50000);
  q.pitch = clamp(Number(opts.pitch ?? 20), 0, 60);
  q.roof = q.roofPlan / Math.cos(q.pitch * Math.PI / 180);
  q.handrail = clamp(Number(opts.handrail) || 0, 0, 5000);
  return q;
}

// s: { coats, deep, walls, eaves, gutters, roof, margin, fee, labour }
function price(q, s, R) {
  const coats = clamp(Math.round(s.coats || 1), 1, 2);
  const coatHrs = (first) => first * (1 + (coats - 1) * R.recoat);
  const perL = s.deep ? R.paintDeep : R.paintLight;
  const L = s.labour || R.labour, lines = [];
  const add = (key, label, hours, paintL, paintRate, other = 0, extra = {}) => {
    const labour = hours * L, paint = paintL * paintRate, cost = labour + paint + other;
    lines.push({ key, label, hours, labour, litres: paintL, paint, other, cost, ...extra });
  };

  if (s.walls !== false && q.wall > 0)
    add('walls', 'External walls', coatHrs(q.wallLow / R.wallLow + q.wallMid / R.wallMid + q.wallHigh / R.wallHigh),
      q.wall * R.paintLpm2 * coats, perL, 0, { qty: q.wall, unit: 'm²' });
  if (s.walls !== false && q.rope > 0)
    add('rope', 'External walls by rope access', 0, 0, 0,
      q.rope * R.ropeM2 * (coats === 1 ? R.ropeOneCoat : 1) + R.ropeAnchor, { qty: q.rope, unit: 'm²' });
  if (s.eaves !== false && q.eave > 0)
    add('eaves', 'Eaves linings', coatHrs(q.eaveLow / R.eaveLow + q.eaveHigh / R.eaveHigh), q.eave * R.paintLpm2 * coats, perL, 0, { qty: q.eave, unit: 'm²' });
  if (s.gutters !== false && q.gutter > 0)
    add('gutters', 'Gutters and fascia', coatHrs(q.gutterLow / R.gutterLow + q.gutterHigh / R.gutterHigh),
      q.gutter * R.gutterGirth * R.paintLpm2 * coats, perL, 0, { qty: q.gutter, unit: 'lm' });
  if (q.handrail > 0)
    add('handrail', 'Handrails and balustrades', coatHrs(q.handrail / R.handrail), q.handrail * 0.5 * R.paintLpm2 * coats, perL, 0, { qty: q.handrail, unit: 'lm' });
  if (s.roof && q.roof > 0)
    add('roof', 'Roof, clean and recoat', q.roof * (1 / R.roofClean + R.roofCoats / R.roofCoat),
      q.roof * R.roofLpm2 * R.roofCoats, R.roofPaintL, R.roofSafety, { qty: q.roof, unit: 'm²' });

  const trade = lines.reduce((a, l) => a + l.hours, 0);
  if (!lines.length) return { lines: [], cost: 0, works: 0, fee: 0, exGst: 0, gst: 0, total: 0, hours: 0, days: 0, litres: 0, margin: 0, feeRate: 0 };

  const area = lines.filter((l) => l.key === 'walls' || l.key === 'eaves').reduce((a, l) => a + l.qty, 0);
  if (trade > 0) add('prelim', 'Set up, protection and clean', Math.max(R.prelimMinHrs, trade * R.prelimShare), 0, 0,
    Math.max(R.sundriesMin, area * R.sundriesPerM2));

  // a face taller than a ladder reaches gets a boom lift for the weeks its share of the work takes
  if (q.boomFaceLen > 0 && trade > 0) {
    const share = q.boomFaceLen / Math.max(1, q.gutter);
    const weeks = Math.max(1, Math.ceil((trade * share) / (R.crew * R.dayHrs * 5)));
    add('access', 'Boom lift for the high faces', 0, 0, 0, weeks * R.ewpWeek * (1 + R.ewpWaiver) + 2 * R.ewpDelivery, { weeks });
  }
  // a high face where a boom can't stand (sloping or crowded ground) gets scaffold, standing for its share of the work
  if (q.scaffArea > 0 && trade > 0) {
    const share = q.scaffFaceLen / Math.max(1, q.gutter);
    const weeks = Math.max(1, Math.ceil((trade * share) / (R.crew * R.dayHrs * 5)));
    add('scaffold', 'Scaffold to the high faces', 0, 0, 0, q.scaffArea * (R.scaffM2 + Math.max(0, weeks - 4) * R.scaffWeekM2), { weeks, qty: q.scaffArea, unit: 'm²' });
  }

  const margin = s.margin, fee = s.fee;
  lines.forEach((l) => (l.sell = l.cost * (1 + margin)));
  const cost = lines.reduce((a, l) => a + l.cost, 0);
  const works = cost * (1 + margin), pm = works * fee, exGst = works + pm, gst = exGst * 0.10;
  const hours = lines.reduce((a, l) => a + l.hours, 0);
  return {
    lines, cost, works, fee: pm, exGst, gst, total: exGst + gst, hours,
    days: Math.ceil((hours / (R.crew * R.dayHrs)) * 2) / 2,
    litres: lines.reduce((a, l) => a + l.litres, 0), margin, feeRate: fee,
  };
}

module.exports = { takeoff, price, accessFor };
