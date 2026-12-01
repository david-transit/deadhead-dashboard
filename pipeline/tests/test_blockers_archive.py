import datetime as dt, json, os, sys, types
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "osrm"))
try: import osmium  # noqa: F401
except ImportError:
    sys.modules["osmium"] = types.SimpleNamespace(SimpleHandler=object, InvalidLocationError=RuntimeError)
import siri_archive as A
import scan_blockers as S

DAY = "2026-11-29"
BOX = (31.9990, 32.0010, 34.7990, 34.8010)


def visit(lat=32.0, lon=34.8, at=f"{DAY}T10:00:00+02:00", ref="5", bearing="0", line="77"):
    return dict(RecordedAtTime=at, MonitoredVehicleJourney=dict(LineRef=line, OperatorRef="3", VehicleRef="9", Bearing=bearing,
                OriginAimedDepartureTime=f"{DAY}T09:30:00+02:00", FramedVehicleJourneyRef=dict(DatedVehicleJourneyRef=ref),
                VehicleLocation=dict(Latitude=str(lat), Longitude=str(lon))))


def snap(*v): return json.dumps(dict(Siri=dict(ServiceDelivery=dict(StopMonitoringDelivery=[dict(MonitoredStopVisit=list(v))]))))


def parse(*v): return A.parse(snap(*v), A.make_grid([BOX]), *A.window(DAY))


def test_minutes_are_utc_in_winter_and_summer():
    assert A.minutes(DAY)[0] == dt.datetime(2026, 11, 29, 4, 0, tzinfo=dt.timezone.utc)
    assert A.minutes("2026-07-01")[0].hour == 3
    assert len(A.minutes(DAY)) == 14 * 60 + A.LATE_MIN + 1


def test_parse_keeps_box_and_window_only():
    got = parse(visit(), visit(lat=32.01), visit(at=f"{DAY}T05:59:59+02:00"), visit(at=f"{DAY}T20:00:01+02:00"), visit(at="2026-11-28T10:00:00+02:00"))
    assert len(got) == 1 and got[0][0] == 0
    p = got[0][1]
    assert (p["line"], p["operator"], p["bearing"]) == (77, 3, 0.0) and p["ride"] == f"{DAY}T09:30:00+02:00|77|5"


def test_parse_missing_bearing_is_none_and_bad_records_are_skipped():
    assert parse(visit(bearing=None))[0][1]["bearing"] is None
    assert parse(visit(lat="x"), visit(at=None), {}) == []


def test_a_point_in_two_boxes_reaches_both():
    assert [i for i, _ in A.parse(snap(visit()), A.make_grid([BOX, BOX]), *A.window(DAY))] == [0, 1]


def test_a_file_that_is_not_a_snapshot_is_failed_and_no_file_is_missing(monkeypatch):
    monkeypatch.setattr(A, "fetch", lambda at: b"{}"); A._init(A.make_grid([BOX]))
    assert A.one((DAY, A.minutes(DAY)[0]))[1] == "failed"
    monkeypatch.setattr(A, "fetch", lambda at: None)
    assert A.one((DAY, A.minutes(DAY)[0]))[1] == "missing"


def test_budget_end_is_reported_as_unread():
    pts, cov = A.read([DAY], [BOX], -1, log=lambda *a, **k: None)
    assert not pts and cov[DAY]["unread"] == cov[DAY]["files"] and A.incomplete(cov, 15) == {DAY: cov[DAY]["files"]}


def test_incomplete_counts_every_kind_of_gap():
    def c(m, f, u): return {DAY: dict(missing=m, failed=f, unread=u)}
    assert A.incomplete(c(5, 5, 5), 15) == {}
    assert A.incomplete(c(5, 5, 6), 15) == {DAY: 16}


def test_check_counts_a_ride_once_in_the_blocked_direction(monkeypatch):
    monkeypatch.setattr(S, "DAYS", [DAY])
    b = dict(kind="way", id=1, dirs=["fw"], box=BOX); segs = [(1, (31.9995, 34.8), (32.0005, 34.8))]
    def P(ref, brg, lon=34.8): return parse(visit(ref=ref, bearing=brg, lon=lon))[0][1]
    r = S.check(b, segs, {DAY: [P("1", "0"), P("1", "0"), P("2", "180"), P("3", "5"), P("4", "0", 34.8005), P("5", None)]})
    assert r["rides"] == 2 and r["per_day"] == {DAY: 2} and r["lines"] == [[3, 77, 2]]
    assert S.check(b, segs, {})["rides"] == 0


# Agan HaAyalot (1.12.2026): two one-way roads 10 m apart, one gate each (2 = entry southbound, 12 = exit northbound); the GPS of
# the buses that enter falls on the exit road. They meet in node 9, the two-way road 9-8-7 goes on north.
M = 1 / 110540
def N(y, x): return (32.0 + y * M, 34.8 + x / (111320 * 0.848))
LOC = {7: N(900, 0), 8: N(500, 0), 9: N(100, 0), 2: N(0, -5), 3: N(-300, -5), 4: N(-310, -60), 5: N(-310, 60), 12: N(0, 5), 13: N(-300, 5)}
ROAD = {1: ([7, 8, 9], True, True), 2: ([9, 2, 3, 4], True, False), 3: ([5, 13, 12, 9], True, False)}


def pt(y, x, brg, sec, ref): return dict(lat=N(y, x)[0], lon=N(y, x)[1], bearing=brg, t=sec, ride=ref, operator=1, line=1)


def gate_node(i):
    nxt, prv = S.edges(ROAD)
    return dict(kind="node", id=i, loc=LOC[i], ways=[2 if i == 2 else 3], box=(LOC[i][0],) * 4, chains=S.chains(i, nxt, prv, LOC))


SEGS = [(w, LOC[a], LOC[c]) for w, (q, _, _) in ROAD.items() for a, c in zip(q, q[1:])]


def test_entering_buses_on_the_neighbour_road_count_for_the_entry_gate_only(monkeypatch):
    monkeypatch.setattr(S, "DAYS", [DAY])
    pts = {DAY: [pt(400, 0, 180, 0, "in1"), pt(-150, 3, 180, 60, "in1"), pt(2, 5, 180, 0, "in2"), pt(300, 0, 180, 5, "slow"), pt(-150, -5, 180, 400, "slow"),
                 pt(-200, 5, 0, 0, "out1"), pt(300, 0, 0, 60, "out1")]}
    assert S.check(gate_node(2), SEGS, pts)["rides"] == 1
    assert S.check(gate_node(12), SEGS, pts)["rides"] == 1


def test_a_point_on_the_node_counts_only_in_the_direction_of_its_road(monkeypatch):
    monkeypatch.setattr(S, "DAYS", [DAY])
    pts = {DAY: [pt(1, 5, 180, 0, "a"), pt(1, 5, 2, 0, "b"), pt(1, 5, None, 0, "c")]}
    r = S.check(gate_node(12), SEGS, pts)
    assert r["rides"] == 1


def test_no_evidence_past_an_exit():
    nxt, prv = S.edges({**ROAD, 4: ([8, 99], True, True)}); loc = {**LOC, 99: N(500, 200)}
    assert {p for be, _ in S.chains(2, nxt, prv, loc) for p in be} & {LOC[7]} == set()
    assert S.passed(S.chains(2, nxt, prv, loc), [pt(700, 0, 180, 0, "x"), pt(-150, -5, 180, 60, "x")]) == set()
