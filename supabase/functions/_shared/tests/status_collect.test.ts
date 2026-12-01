import { test } from "node:test";
import assert from "node:assert/strict";
import { collect, CATALOG, DAYS_URL, type Deps, type Figures } from "../status/collect.ts";
import type { Item } from "../status/levels.ts";

const NOW = new Date("2026-11-19T10:00:00Z");
const FIG: Figures = { wa_spend: 0, wa_cap: 20, g_day: 50, g_month: 350, mail_day: 12, mail_month: 140, mail_cap: 100,
  db_bytes: 16 * 1048576, storage_bytes: 30 * 1048576, alert_channel: "email",
  manual: CATALOG.filter(c => c.grp === "manual").map(c => ({ key: c.key, checked_on: "2026-11-19" })) };
const run = (conclusion: string, created_at: string) => ({ status: "completed", conclusion, created_at, html_url: "https://gh/run" });
function deps(over: Partial<Deps> = {}): Deps {
  return {
    figures: async () => FIG,
    text: async () => '(window.OPDAYS=window.OPDAYS||{})["derech-egged"]={"days": ["2026-11-17"]}',
    json: async (u: string) => {
      if (u === "https://api.github.com/repos/david-transit/deadhead-dashboard/actions/cache/usage") return { active_caches_size_in_bytes: 1.44 * 1073741824 };
      if (u.includes("backup-weekly")) return { workflow_runs: [run("success", "2026-11-17T08:00:00Z")] };
      if (u.includes("bus-blockers-weekly")) return { workflow_runs: [run("failure", "2026-11-17T08:00:00Z")] };
      if (u.includes("dns.google")) return { Status: 0, Answer: [{ type: 15, data: "41 route1.mx.cloudflare.net." }, { type: 15, data: "84 route2.mx.cloudflare.net." }] };
      if (u.includes("rdap")) return { events: [{ eventAction: "expiration", eventDate: "2027-11-15T00:00:00Z" }] };
      throw new Error("unexpected " + u);
    },
    meta: async () => ({ health_status: { can_send_message: "AVAILABLE" }, quality_rating: "GREEN" }),
    probe: async (u: string) => u.endsWith("/api/health") ? { status: 200, body: '{"status":"ok"}' }
      : { status: 302, body: "", location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/app" },
    ...over,
  };
}
const by = (items: Item[]) => Object.fromEntries(items.map(i => [i.key, i]));

test("all fine: 16 items in catalog order, readings", async () => {
  const items = await collect(deps(), [], NOW);
  assert.equal(items.length, 16);
  assert.deepEqual(items.map(i => i.ord), [...Array(16).keys()]);
  const b = by(items);
  assert.equal(b.mail_day.level, "ok"); assert.equal(b.mail_day.reading, "12 מתוך 100");
  assert.equal(b.google_routes.reading, "350 מתוך 4,500 · היום 50 מתוך 300");
  assert.equal(b.m_planner.title, "שרת התכנון"); // no personal names in messages (spec §3)
  assert.equal(b.gh_cache.reading, "1.4GB מתוך 10GB");
  assert.equal(b.db_size.reading, "16MB מתוך 500MB");
  assert.equal(b.storage_size.reading, "30MB מתוך 1GB"); assert.equal(b.storage_size.level, "ok");
  assert.equal(b.wa_spend.reading, "0 ₪ מתוך 20 ₪"); assert.equal(b.wa_spend.note, "ממתין לאימות העסק");
  assert.equal(b.nightly.level, "ok"); assert.equal(b.nightly.reading, "היום האחרון: 17.11");
  assert.equal(b.blockers.level, "bad"); assert.equal(b.blockers.red_since, NOW.toISOString());
  assert.equal(b.domain.reading, "בתוקף עד 15.11.2027");
  assert.equal(b.m_supabase.level, "ok"); assert.equal(b.m_supabase.reading, "נבדק ידנית: 19.11");
});
test("GitHub 403: its three rows grey with the previous value; others fine", async () => {
  const prev = await collect(deps(), [], NOW);
  const later = new Date(NOW.getTime() + 3600000);
  const gh403 = deps({ json: async (u: string) => { if (u.includes("api.github.com")) throw new Error("403"); return deps().json(u) } });
  const b = by(await collect(gh403, prev, later));
  for (const k of ["gh_cache", "backup", "blockers"]) { assert.equal(b[k].level, "unknown"); assert.equal(b[k].unknown_since, later.toISOString()) }
  assert.equal(b.gh_cache.reading, "1.4GB מתוך 10GB");
  assert.match(b.gh_cache.note!, /^לא נבדק – \d\d:\d\d$/);
  assert.equal(b.blockers.red_since, prev.find(i => i.key === "blockers")!.red_since); // red stays remembered while grey
  assert.equal(b.domain.level, "ok"); assert.equal(b.mail_day.level, "ok");
});
test("grey for more than 24 hours turns yellow", async () => {
  const prev = (await collect(deps(), [], NOW)).map(i => i.key === "domain" ? { ...i, level: "unknown" as const, unknown_since: "2026-11-18T09:00:00Z" } : i);
  const noRdap = deps({ json: async (u: string) => { if (u.includes("rdap")) throw new Error("down"); return deps().json(u) } });
  assert.equal(by(await collect(noRdap, prev, NOW)).domain.level, "warn");
});
test("figures() fails: database rows grey, days.js and RDAP still computed", async () => {
  const b = by(await collect(deps({ figures: async () => { throw new Error("db") } }), [], NOW));
  for (const k of ["wa_spend", "google_routes", "mail_day", "mail_month", "db_size", "storage_size"]) assert.equal(b[k].level, "unknown");
  assert.equal(b.nightly.level, "ok"); assert.equal(b.domain.level, "ok");
});
test("manual row not checked for 31 days is yellow", async () => {
  const f = { ...FIG, manual: FIG.manual.map(m => m.key === "m_supabase" ? { ...m, checked_on: "2026-10-19" } : m) };
  assert.equal(by(await collect(deps({ figures: async () => f }), [], NOW)).m_supabase.level, "warn");
});
test("manual row not opened for more than 60 days is red", async () => {
  const f = { ...FIG, manual: FIG.manual.map(m => m.key === "m_supabase" ? { ...m, checked_on: "2026-09-19" } : m) };
  const i = by(await collect(deps({ figures: async () => f }), [], NOW)).m_supabase;
  assert.equal(i.level, "bad"); assert.equal(i.red_since, NOW.toISOString());
});
test("red keeps its red_since", async () => {
  const prev = (await collect(deps(), [], NOW)).map(i => i.key === "blockers" ? { ...i, red_since: "2026-11-18T00:00:00Z" } : i);
  assert.equal(by(await collect(deps(), prev, NOW)).blockers.red_since, "2026-11-18T00:00:00Z");
});

test("the day list is read from the public hash list (operator files are in private Storage)", () => {
  assert.equal(DAYS_URL("derech-egged"), "https://yalla-sa.app/deadhead-dashboard/data/derech-egged/hashes.json");
});

// automatic checks (David 1.12): WhatsApp account through Meta, and the planner's own health address
const metaOf = async (m: () => Promise<unknown>, prev: Item[] = []) => by(await collect(deps({ meta: m }), prev, NOW)).m_meta;
test("WhatsApp account: available is green and no longer a manual row", async () => {
  const i = await metaOf(deps().meta);
  assert.equal(i.grp, "runs"); assert.equal(i.level, "ok"); assert.equal(i.reading, "תקין · 19.11 12:00");
});
test("WhatsApp account: limited is yellow with Meta's reason, blocked is red", async () => {
  const lim = await metaOf(async () => ({ health_status: { can_send_message: "LIMITED", entities: [{ entity_type: "BUSINESS", can_send_message: "LIMITED", additional_info: ["Business not verified"] }] }, quality_rating: "GREEN" }));
  assert.equal(lim.level, "warn"); assert.equal(lim.reading, "מוגבל · 19.11 12:00"); assert.equal(lim.note, "Business not verified");
  const bl = await metaOf(async () => ({ health_status: { can_send_message: "BLOCKED", entities: [{ entity_type: "WABA", can_send_message: "BLOCKED", errors: [{ error_code: 1, error_description: "Payment missing" }] }] } }));
  assert.equal(bl.level, "bad"); assert.equal(bl.note, "Payment missing");
});
test("WhatsApp account: low quality rating is not green", async () => {
  const h = { can_send_message: "AVAILABLE" };
  assert.equal((await metaOf(async () => ({ health_status: h, quality_rating: "YELLOW" }))).level, "warn");
  assert.equal((await metaOf(async () => ({ health_status: h, quality_rating: "RED" }))).level, "bad");
});
test("WhatsApp account: a failed or unexpected answer is grey, never green", async () => {
  assert.equal((await metaOf(async () => { throw new Error("401") })).level, "unknown");
  assert.equal((await metaOf(async () => ({}))).level, "unknown");
  assert.equal((await metaOf(async () => ({ health_status: { can_send_message: "NEW_VALUE" } }))).level, "unknown");
});
test("an old manual reading is not shown once the automatic check fails", async () => {
  const prev = [{ ...(await collect(deps(), [], NOW)).find(i => i.key === "m_meta")!, grp: "manual" as const, level: "manual" as const, reading: "נבדק ידנית: 19.11" }];
  const i = await metaOf(async () => { throw new Error("401") }, prev);
  assert.equal(i.reading, "—"); assert.equal(i.level, "unknown");
});
const planner = async (status: number, body = "") => by(await collect(deps({ probe: async (u: string) => u.endsWith("/api/health") ? { status, body } : deps().probe(u) }), [], NOW)).m_planner;
test("planner server: its own health answer is green; no connection is yellow, not red (a personal computer)", async () => {
  assert.equal((await planner(200, '{"status":"ok"}')).level, "ok");
  const off = await planner(530, "error code: 1033");
  assert.equal(off.level, "warn"); assert.equal(off.reading, "לא מחובר · 19.11 12:00");
  assert.equal((await planner(502)).level, "warn");
});
test("planner server: a login page or any other answer is grey, it does not prove the server works", async () => {
  assert.equal((await planner(302)).level, "unknown");
  assert.equal((await planner(200, "<html>sign in</html>")).level, "unknown");
  assert.equal((await planner(404)).level, "unknown");
});
test("the automatic rows survive a database failure", async () => {
  const b = by(await collect(deps({ figures: async () => { throw new Error("db") } }), [], NOW));
  assert.equal(b.m_meta.level, "ok"); assert.equal(b.m_planner.level, "ok"); assert.equal(b.m_cloudflare.level, "ok"); assert.equal(b.m_supabase.level, "unknown");
});

test("WhatsApp not set up yet: grey for good, never yellow, no failure note", async () => {
  const i = await metaOf(async () => null, [{ ...(await collect(deps(), [], NOW)).find(x => x.key === "m_meta")!, level: "unknown" as const, unknown_since: "2026-11-10T00:00:00Z" }]);
  assert.equal(i.level, "unknown"); assert.equal(i.reading, "עוד לא הוגדר"); assert.equal(i.note, null); assert.equal(i.unknown_since, null);
});
const cf = async (over: Partial<Deps>) => by(await collect(deps(over), [], NOW)).m_cloudflare;
test("Cloudflare: mail records and the sign-in page, no key and no manual row", async () => {
  const i = await cf({});
  assert.equal(i.grp, "runs"); assert.equal(i.level, "ok"); assert.equal(i.reading, "תקין · 19.11 12:00");
});
test("Cloudflare: wrong mail records or a missing sign-in page are red and named", async () => {
  const mx = await cf({ json: async (u: string) => u.includes("dns.google") ? { Status: 0, Answer: [{ type: 15, data: "10 mx.example.com." }] } : deps().json(u) });
  assert.equal(mx.level, "bad"); assert.equal(mx.note, "מייל נכנס");
  const none = await cf({ json: async (u: string) => u.includes("dns.google") ? { Status: 0 } : deps().json(u) });
  assert.equal(none.level, "bad");
  const open = await cf({ probe: async (u: string) => u.endsWith("/api/health") ? deps().probe(u) : { status: 200, body: "<html>" } });
  assert.equal(open.level, "bad"); assert.equal(open.note, "כניסה לכלי התכנון");
  const other = await cf({ probe: async (u: string) => u.endsWith("/api/health") ? deps().probe(u) : { status: 302, body: "", location: "https://evil.example/?x=.cloudflareaccess.com" } });
  assert.equal(other.level, "bad");
});
test("Cloudflare: a resolver or a site that does not answer is grey", async () => {
  assert.equal((await cf({ json: async (u: string) => { if (u.includes("dns.google")) throw new Error("down"); return deps().json(u) } })).level, "unknown");
  assert.equal((await cf({ json: async (u: string) => u.includes("dns.google") ? { Status: 2 } : deps().json(u) })).level, "unknown");
  assert.equal((await cf({ probe: async (u: string) => u.endsWith("/api/health") ? deps().probe(u) : { status: 503, body: "" } })).level, "unknown");
});

test("a manual row says it was opened when a person opened the link, and leads to the result itself", async () => {
  const f = { ...FIG, manual: FIG.manual.map(m => m.key === "m_supabase" ? { ...m, opened: true } : m) };
  const b = by(await collect(deps({ figures: async () => f }), [], NOW));
  assert.equal(b.m_supabase.reading, "נפתח לבדיקה: 19.11");
  assert.equal(b.m_google_billing.reading, "נבדק ידנית: 19.11");
  assert.match(b.m_supabase.link!, /\/org\/[a-z]+\/usage$/); // the whole organization: the page shows the quotas
  assert.equal(b.m_supabase.note, "מכסה בחינם: תעבורה 5GB · הפעלות 500,000 · משתמשים 50,000"); assert.equal(b.m_google_billing.note, null);
  assert.match(b.m_google_billing.link!, /\/billing\/linkedaccount\?project=yalla-sa-routes$/);
  assert.match(b.google_routes.link!, /\/google\/maps-apis\/metrics\?project=yalla-sa-routes$/);
  assert.match(b.google_routes.note!, /30 days/); // the page opens on one day and looks empty
});
