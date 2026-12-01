/* Hands the Google Maps browser key to the estimator pages as a tiny script:
     <script src="/api/maps-key"></script>  ->  window.DECA_MAPS_KEY = '...';
   The key lives in the Vercel environment variable DECA_MAPS_KEY rather than in this public
   repository. It is a browser key, so a visitor's browser still receives it; Google locks it to
   this website's addresses and to the four Maps services the estimators use. */
'use strict';

module.exports = (req, res) => {
  const key = String(process.env.DECA_MAPS_KEY || '').replace(/[^A-Za-z0-9_-]/g, '');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).send(`window.DECA_MAPS_KEY = '${key}';\n`);
};
