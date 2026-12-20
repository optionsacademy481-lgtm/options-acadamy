'use strict';
// Vercel serverless entry point. All /api/* and /healthz traffic is
// rewritten here (see vercel.json); static files in public/ are served
// by Vercel's CDN directly.
module.exports = require('../server.js').handler;
