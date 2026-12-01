// R8ב (David 1.12.2026): a gate way counts only when the route through it is shorter in km.
const { test } = require("node:test"), assert = require("node:assert");
const ROUTE = require("../assets/route.js"), GATE = require("../pipeline/osrm/gate.js");
const A = [31.86, 35.155], B = [31.79, 35.2];
const osrm = (km, o = {}) => ({ code: "Ok", waypoints: [{ distance: 2 }, { distance: 2 }], routes: [{ distance: km * 1000, duration: 1200,
  legs: [{ steps: [{ name: "x", ref: "", maneuver: { type: "depart" }, distance: km * 1000,
    intersections: [{ location: [A[1], A[0]], bearings: [0], out: 0, ...(o.gate ? { classes: ["gate"] } : {}) }] }] }] }] });
function router(main, alt, log = []) {
  return GATE.make(ROUTE, async u => { log.push(u); const ex = u.includes("exclude=gate");
    const r = ex ? alt : main; if (r instanceof Error) throw r; return r; }, { gapMs: 0 });
}
test("longer through the gate: the usual road counts, the gate road is kept beside it", async () => {
  const r = await router(osrm(18.31, { gate: 1 }), osrm(17.15)).smart(A, B);
  assert.equal(r.km, 17.15); assert.deepEqual([r.gate.used, r.gate.km], [0, 18.31]);
});
test("shorter through the gate: the gate road counts", async () => {
  const r = await router(osrm(5.5, { gate: 1 }), osrm(11.8)).smart(A, B);
  assert.equal(r.km, 5.5); assert.deepEqual([r.gate.used, r.gate.km], [1, 11.8]);
});
test("equal km: not shorter, so the usual road counts", async () => {
  const r = await router(osrm(9, { gate: 1 }), osrm(9)).smart(A, B);
  assert.equal(r.km, 9); assert.equal(r.gate.used, 0);
});
test("no other road: the gate road counts", async () => {
  const r = await router(osrm(5, { gate: 1 }), { code: "NoRoute" }).smart(A, B);
  assert.equal(r.km, 5); assert.deepEqual(r.gate, { used: 1, km: null, min: null });
});
test("a route that does not touch a gate asks once, without exclude", async () => {
  const log = [], r = await router(osrm(7), osrm(1), log).smart(A, B);
  assert.equal(r.km, 7); assert.equal(r.gate, undefined); assert.equal(log.length, 1); assert.ok(!log[0].includes("exclude"));
});
test("the second route failed: never a silent gate, the leg is refused (the caller falls back)", async () => {
  await assert.rejects(router(osrm(18, { gate: 1 }), new Error("down")).smart(A, B));
});
