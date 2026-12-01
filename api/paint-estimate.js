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

   Only one lump sum goes back, with GST, and a list of what it includes
   (quantities, no prices). No price per item, no fee, no margin, no hours or
   rates (Tom, 2 Dec 2026): the breakdown is for the written quotation.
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
    boomOK: !(f && f.boomOK === false),
    access: f && ['ladder', 'boom', 'scaffold', 'rope'].includes(f.access) ? f.access : null,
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
    access: 'Boom lift for the walls above ladder height, delivered and collected',
    scaffold: `Scaffold to the high walls where a boom lift can't stand level, ${n0(q.scaffArea)} m² of scaffold, erected and dismantled`,
  };
  // One lump sum only. The person sees what is included, never a price per item, a fee or a margin
  // (Tom, 2 Dec 2026): the breakdown comes in the written quotation.
  const included = p.lines.filter((l) => detail[l.key]).map((l) => ({ label: l.label, detail: detail[l.key] }));
  const wallsI = included.find((l) => l.label === 'External walls'), ropeI = included.find((l) => l.label === 'External walls by rope access');
  if (wallsI && ropeI && q.wall < 0.05 * q.rope) {
    ropeI.detail = `${n0(q.rope + q.wall)} m², mostly by rope access on faces over 15 m, anchorage tested and certified`;
    included.splice(included.indexOf(wallsI), 1);
  }
  const subtotal = Math.round(p.exGst / 100) * 100;

  // Safety rail: a price far above what a repaint costs per m2 of wall means the access read off the model
  // is not to be trusted (a stepped or terraced building, walkways and lower roofs built onto the walls).
  // Then show no number and ask for the building to be sent in.
  const area = q.wall + q.rope;
  if (area > 0 && subtotal / area > (MODEL.maxPerM2 || 110))
    return {
      ok: true, review: true, area: Math.round(area), tallest: Math.round(q.maxH * 10) / 10, included,
      message: 'Access round this building is more involved than we can read off a 3D model, so we would rather not put a number on it here. Send it to us and we will price it properly.',
    };

  const notes = [];
  if (coats === 1) notes.push('One coat over sound existing paint in a similar colour. A colour change, or paint that is chalking or peeling, needs two, so switch to two coats above.');
  if (q.rope > 0) notes.push('Faces over 15 m are priced by rope access. If the building already has a certified anchor system we use it, and the anchorage allowance comes down.');
  if (glazing === 'solid') notes.push('Walls are priced over normal windows. If the facade is largely glass, choose that above and the area comes down.');
  notes.push('Repairs to render, timber or concrete found during preparation are not included. We price them in writing before starting.');

  return {
    ok: true,
    area: Math.round(q.wall + q.rope),
    tallest: Math.round(q.maxH * 10) / 10,
    included,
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
