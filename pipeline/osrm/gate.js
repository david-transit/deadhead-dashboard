// R8ב (PRD of the deadhead module, David 1.12.2026): a road behind a gate (local/bus_gates.csv, class "gate" in the bus graph)
// counts only when the route through it is shorter in km; otherwise the usual road counts. That a bus CAN pass is no proof
// that the driver goes there. Exception to R8א until there are travel times from the travel-time engine.
// make(ROUTE, fetchJ, {gapMs}) -> {smart} like assets/route.js. When the gate was touched the answer carries
//   gate: {used: 1 the gate road counts / 0 the usual road counts, km, min: of the OTHER road (null = there is none)}.
// If the second route fails (not: has no road) smart() throws: no silent choice of the gate.
const CLASS = "gate";
const touches = j => !!j && Array.isArray(j.routes) && j.routes.some(r => (r.legs || []).some(l => (l.steps || []).some(s =>
  (s.intersections || []).some(x => (x.classes || []).includes(CLASS)))));

function make(ROUTE, fetchJ, o = {}) {
  let seen = false;
  const opt = { gapMs: o.gapMs == null ? 0 : o.gapMs };
  const main = ROUTE.make({ ...opt, fetch: async u => { const j = await fetchJ(u); if (touches(j)) seen = true; return j; } });
  // /nearest only finds points on roads; the rule is about routes
  const alt = ROUTE.make({ ...opt, fetch: u => fetchJ(u.includes("/route/v1/") ? `${u}&exclude=${CLASS}` : u) });
  async function smart(a, b, q) {
    seen = false;
    const r = await main.smart(a, b, q);
    if (!r || !seen) return r;
    const n = await alt.smart(a, b, q);
    const other = x => (x ? { km: x.km, min: x.min } : { km: null, min: null });
    const gateWins = !n || (n.u && !r.u) || (r.km < n.km && !(r.u && !n.u));
    return gateWins ? { ...r, gate: { used: 1, ...other(n) } } : { ...n, gate: { used: 0, ...other(r) } };
  }
  return { smart };
}
module.exports = { make, touches, CLASS };
