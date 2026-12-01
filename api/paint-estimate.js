/* ==========================================================================
   Deca exterior painting estimator - server side
   ==========================================================================
   The page measures the building (each wall face's length and height, off
   Google's 3D model and the Queensland Government building outline) and sends
   the faces here. This prices them.

   This repository is PUBLIC, so nothing proprietary lives in it. Production
   rates, labour cost, paint prices, access costs and margin are read from one
   Vercel environment variable, DECA_PAINT_MODEL, holding JSON. It is printed
   by write-model-json.py in Deca's internal painting calculator folder. With
   it unset the estimator declines politely rather than guessing.

   Only sell figures go back: one amount per element, the project management
   fee and GST. Never hours, crew, days or an hourly rate, because those let
   anyone divide one number into another and read the production rates off.
   ========================================================================== */

'use strict';

const { takeoff, price } = require('./_paint-engine.js');

let MODEL = null;
try {
  if (process.env.DECA_PAINT_MODEL) MODEL = JSON.parse(process.env.DECA_PAINT_MODEL);
} catch (e) { MODEL = null; }

function modelReady() {
  return !!(MODEL && MODEL.labour > 0 && MODEL.wallLow > 0 && MODEL.glazing && MODEL.ropeM2 > 0 && MODEL.margin >= 0);
}

const round10 = (n) => Math.round(n / 10) * 10;
const n0 = (v) => Math.round(v).toLocaleString('en-AU');
const n1 = (v) => (Math.round(v * 10) / 10).toLocaleString('en-AU');
const num = (v, lo, hi, d) => { const x = Number(v); return isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };

function estimate(input) {
  if (!modelReady())
    return { ok: false, error: 'The painting estimator is being set up just now. Please call us on 07 5571 0997 and we will price it straight away.' };

  const raw = Array.isArray(input.faces) ? input.faces.slice(0, 300) : [];
  const faces = raw.map((f) => ({
    len: num(f && f.len, 0, 400, 0),
    h: num(f && f.h, 0, 120, 0),
    on: !(f && f.on === false),
  })).filter((f) => f.len >= 0.3 && f.h >= 1);
  if (!faces.some((f) => f.on))
    return { ok: false, error: 'Find the building first, or enter its size, so there are walls to price.' };
  if (faces.filter((f) => f.on).some((f) => f.h > 60))
    return { ok: false, error: 'Over 60 m is outside what we price online. Please call us on 07 5571 0997.' };

  const glazing = ['solid', 'some', 'lots'].includes(input.glazing) ? input.glazing : 'solid';
  const coats = Number(input.coats) === 2 ? 2 : 1;
  const scope = { walls: input.walls !== false, eaves: input.eaves !== false, gutters: input.gutters !== false };
  if (!scope.walls && !scope.eaves && !scope.gutters && !(Number(input.handrail) > 0))
    return { ok: false, error: 'Tick at least one thing to paint.' };

  const q = takeoff(faces, {
    eave: num(input.eave, 0, 1.5, 0.45), handrail: num(input.handrail, 0, 2000, 0), glazing, roofArea: 0, pitch: 0,
  }, MODEL);
  const p = price(q, { coats, deep: !!input.deep, ...scope, roof: false, margin: MODEL.margin, fee: MODEL.fee }, MODEL);
  if (!p.lines.length) return { ok: false, error: 'Nothing to price with those choices.' };

  const detail = {
    walls: `${n0(q.wall)} m² measured face by face, ${coats === 2 ? 'two coats' : 'one coat'}${glazing !== 'solid' ? ', glazing taken off' : ''}`,
    rope: `${n0(q.rope)} m² on faces over 15 m, by rope access, anchorage tested and certified`,
    eaves: `${n1(q.eave)} m² of eave lining`,
    gutters: `${n1(q.gutter)} lineal metres`,
    handrail: `${n0(q.handrail)} lineal metres, brush applied`,
    prelim: 'Protection of paths, gardens and glazing, preparation materials, daily and final clean',
    access: 'Boom lift for the faces above ladder height, delivered and collected',
  };
  let lines = p.lines.map((l) => ({ key: l.key, label: l.label, detail: detail[l.key] || '', amount: round10(l.sell) }));
  // on a tower, a sliver of low wall (a podium notch) reads oddly as its own line: fold it into the rope work
  const walls = lines.find((l) => l.key === 'walls'), rope = lines.find((l) => l.key === 'rope');
  if (walls && rope && q.wall < 0.05 * q.rope) {
    rope.amount += walls.amount;
    rope.detail = `${n0(q.rope + q.wall)} m², mostly by rope access on faces over 15 m, anchorage tested and certified`;
    lines = lines.filter((l) => l !== walls);
  }
  const gut = lines.find((l) => l.key === 'gutters');
  if (rope && gut && gut.amount < 250) { rope.amount += gut.amount; lines = lines.filter((l) => l !== gut); }
  lines = lines.map(({ key, ...l }) => l);
  const works = lines.reduce((s, l) => s + l.amount, 0);
  const fee = round10(works * MODEL.fee);
  if (fee > 0) lines.push({ label: 'Project management', detail: 'Programme, supervision, quality checks and handover', amount: fee });
  const subtotal = works + fee;

  const notes = [];
  if (coats === 1) notes.push('One coat over sound existing paint in a similar colour. A colour change, or paint that is chalking or peeling, needs two, so switch to two coats above.');
  if (q.rope > 0) notes.push('Faces over 15 m are priced by rope access. If the building already has a certified anchor system we use it, and the anchorage allowance comes down.');
  if (glazing === 'solid') notes.push('Walls are priced over normal windows. If the facade is largely glass, choose that above and the area comes down.');
  notes.push('Repairs to render, timber or concrete found during preparation are not included. We price them in writing before starting.');

  return {
    ok: true,
    area: Math.round(q.wall + q.rope),
    tallest: Math.round(q.maxH * 10) / 10,
    lines,
    subtotal,
    gst: Math.round(subtotal * 0.1),
    total: Math.round(subtotal * 1.1),
    notes,
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'POST only' }); return; }
  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    if (!body || typeof body !== 'object') body = {};
    const result = estimate(body);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (e) {
    res.status(400).json({ ok: false, error: 'Could not read that building. Please check and try again.' });
  }
};

module.exports.estimate = estimate;
