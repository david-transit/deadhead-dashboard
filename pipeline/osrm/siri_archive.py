"""GPS points near given boxes, from Hasadna's raw SIRI archive (Open Bus, the public workshop for public knowledge).

One Brotli JSON file per minute (path in UTC), a snapshot of every bus in the country. Every file of the window is read once, kept in
memory only, and only the points inside a box are kept. A minute that has no file, or that could not be read (after retries, or because
the time budget ended), is reported as missing: the caller decides whether the day is complete."""
import collections, datetime as dt, json, time, urllib.error, urllib.request
from concurrent.futures import ProcessPoolExecutor, wait, FIRST_COMPLETED
from zoneinfo import ZoneInfo

BASE = "https://openbus-stride-public.s3.eu-west-1.amazonaws.com/stride-siri-requester/"
TZ = ZoneInfo("Asia/Jerusalem")
FROM_H, TO_H = 6, 20     # Israel time, both ends included (by the time the bus recorded)
LATE_MIN = 5             # snapshots after the window: a point recorded before 20:00 may appear a few minutes later
CELL = 200               # grid: 1/200 of a degree
PROCS, TRIES = 4, 4
UA = {"User-Agent": "deadhead-bus-review/1.0"}


def window(day):
    d = dt.date.fromisoformat(day)
    return dt.datetime(d.year, d.month, d.day, FROM_H, tzinfo=TZ), dt.datetime(d.year, d.month, d.day, TO_H, tzinfo=TZ)


def minutes(day):
    """the UTC minutes of the files to read for a day"""
    a, b = (x.astimezone(dt.timezone.utc) for x in window(day))
    n = int((b - a).total_seconds() // 60) + LATE_MIN
    return [a + dt.timedelta(minutes=i) for i in range(n + 1)]


def make_grid(boxes):
    """boxes (lat0, lat1, lon0, lon1) -> {cell: [(i, box)]}"""
    g = collections.defaultdict(list)
    for i, b in enumerate(boxes):
        for x in range(int(b[0] * CELL), int(b[1] * CELL) + 1):
            for y in range(int(b[2] * CELL), int(b[3] * CELL) + 1): g[(x, y)].append((i, b))
    return dict(g)


def fnum(v):
    try: return float(v)
    except (TypeError, ValueError): return None


def parse(raw, grid, lo, hi):
    """one snapshot -> [(box index, point)]; raises on a file that is not a SIRI snapshot"""
    out = []
    for dl in json.loads(raw)["Siri"]["ServiceDelivery"]["StopMonitoringDelivery"]:
        for v in dl.get("MonitoredStopVisit") or []:
            j = v.get("MonitoredVehicleJourney") or {}; loc = j.get("VehicleLocation") or {}
            lat, lon = fnum(loc.get("Latitude")), fnum(loc.get("Longitude"))
            if lat is None or lon is None: continue
            cell = grid.get((int(lat * CELL), int(lon * CELL)))
            if not cell: continue
            hits = [i for i, b in cell if b[0] <= lat <= b[1] and b[2] <= lon <= b[3]]
            if not hits: continue
            try: at = dt.datetime.fromisoformat(v["RecordedAtTime"])
            except (KeyError, TypeError, ValueError): continue
            if at.tzinfo is None: at = at.replace(tzinfo=TZ)
            if not lo <= at <= hi: continue
            ref, dep = (j.get("FramedVehicleJourneyRef") or {}).get("DatedVehicleJourneyRef"), j.get("OriginAimedDepartureTime")
            p = dict(lat=lat, lon=lon, bearing=fnum(j.get("Bearing")), t=at.timestamp(), ride=f"{dep}|{j.get('LineRef')}|{ref}",
                     operator=fnum(j.get("OperatorRef")), line=fnum(j.get("LineRef")))
            for k in ("operator", "line"): p[k] = int(p[k]) if p[k] is not None else None
            out += [(i, p) for i in hits]
    return out


def fetch(at):
    """the decompressed file of a minute; None = the archive has no such file"""
    import brotli
    for t in range(TRIES):
        try:
            req = urllib.request.Request(BASE + at.strftime("%Y/%m/%d/%H/%M") + ".br", headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r: return brotli.decompress(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            err = e
        except Exception as e: err = e
        time.sleep(2 * (t + 1))
    raise err


_grid = None


def _init(g):
    global _grid
    _grid = g


def one(job):
    """(day, minute) -> (day, "read" | "missing" | "failed", points)"""
    day, at = job
    try:
        raw = fetch(at)
        if raw is None: return day, "missing", []
        return day, "read", parse(raw, _grid, *window(day))
    except Exception as e: return day, "failed", repr(e)[:200]


def read(days, boxes, budget_s, log=print):
    """-> (points: {box index: {day: [point by time]}}, coverage: {day: {files, read, missing, failed, unread}})"""
    t0 = time.monotonic(); jobs = iter([(d, m) for d in days for m in minutes(d)])
    cov = {d: dict(files=len(minutes(d)), read=0, missing=0, failed=0, unread=0) for d in days}
    pts = collections.defaultdict(lambda: collections.defaultdict(list)); n = 0; stop = False
    with ProcessPoolExecutor(PROCS, initializer=_init, initargs=(make_grid(boxes),)) as ex:
        run = set()
        while True:
            stop = stop or time.monotonic() - t0 > budget_s
            while not stop and len(run) < PROCS * 4:
                j = next(jobs, None)
                if j is None: break
                run.add(ex.submit(one, j))
            if not run: break
            done, run = wait(run, return_when=FIRST_COMPLETED)
            for f in done:
                day, state, got = f.result(); n += 1
                cov[day][state] += 1
                if state == "failed": log("failed file:", day, got, flush=True); got = []
                for i, p in got: pts[i][day].append(p)
                if n % 250 == 0: log(f"read {n} files of {sum(c['files'] for c in cov.values())}, {time.monotonic() - t0:.0f} s", flush=True)
    for c in cov.values(): c["unread"] = c["files"] - c["read"] - c["missing"] - c["failed"]
    for by in pts.values():
        for l in by.values(): l.sort(key=lambda p: (p["t"], p["ride"]))
    return pts, cov


def incomplete(cov, max_gap):
    """{day: minutes not read} for the days with more than max_gap such minutes"""
    gaps = {d: c["missing"] + c["failed"] + c["unread"] for d, c in cov.items()}
    return {d: n for d, n in gaps.items() if n > max_gap}
