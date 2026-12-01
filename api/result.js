const { build } = require('../core');

let cache = null; // {at, data}
const TTL = 60_000;

module.exports = async (req, res) => {
  try {
    const token = process.env.API_TOKEN; // секрет лежит только в env
    if (!token) throw new Error('API_TOKEN is not set');
    if (!cache || Date.now() - cache.at > TTL) cache = { at: Date.now(), data: await build(token) };
    const { result, shared, meta } = cache.data;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 's-maxage=60');
    const debug = req.url && req.url.includes('debug=1');
    res.status(200).send(JSON.stringify(debug ? { ...result, _debug: { shared_contacts: shared, ...meta } } : result));
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
};
