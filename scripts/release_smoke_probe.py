"""Read-only mounted probe for the packaged ARM64 application. Never import host application code."""

import argparse
import base64
import gzip
import hashlib
import http.cookiejar
import json
import os
import platform
import re
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from contextlib import closing, contextmanager
from io import BytesIO
from pathlib import Path
from uuid import uuid4

SCENARIOS = ("core", "upload", "receipts", "monthly", "reports")
MONTH = "2026-10"
YEAR = "2026"
REPORT = "/api/husbandry/report"
EXPORT = "/api/husbandry/export"
SERVER = "http://127.0.0.1:55174"
ROOMS = (
    ("模拟数据 8014", 36, "示例甲组"),
    ("模拟 8031", 24, "示例乙组"),
    ("模拟 8032", 18, "示例丙组"),
    ("模拟 8033", 13, "示例丁组、示例戊组"),
    ("模拟岛区 201", 8, "示例己组"),
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Client:
    def __init__(self):
        self.session = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            NoRedirect(),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
        )

    def open(self, path, data=None, **headers):
        assert path.startswith("/") and not path.startswith("//"), "Only isolated server requests are permitted"
        return self.session.open(urllib.request.Request(SERVER + path, data=data, headers=headers), timeout=90)

    def request(self, path, payload=None):
        data = json.dumps(payload).encode() if payload is not None else None
        headers = {"Content-Type": "application/json"} if data else {}
        with self.open(path, data, **headers) as response:
            return response.read()

    def api(self, path, payload=None):
        return json.loads(self.request(path, payload))

    def reject(self, path, payload, status):
        try:
            self.request(path, payload)
        except urllib.error.HTTPError as error:
            with error:
                assert error.code == status, f"Expected {status} at {path}, got {error.code}"
                assert json.loads(error.read())["error"]
        else:
            raise AssertionError(f"Expected rejection at {path}")

    def upload(self, path, binary, payload=None):
        boundary = "cl-" + uuid4().hex
        body = ""
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False)
            body = f'--{boundary}\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{data}\r\n'
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="one.png"\r\n'
        body += "Content-Type: image/png\r\n\r\n"
        content = body.encode() + binary + f"\r\n--{boundary}--\r\n".encode()
        with self.open(path, content, **{"Content-Type": "multipart/form-data; boundary=" + boundary}) as response:
            return json.loads(response.read())


@contextmanager
def isolated_server(root):
    credentials = {"username": "release-smoke", "password": uuid4().hex}
    database = root / "isolated.sqlite"
    environment = dict(
        os.environ,
        CAGELEDGER_HOST="127.0.0.1",
        CAGELEDGER_PORT="55174",
        CAGELEDGER_DB=str(database),
        CAGELEDGER_DATA_ROOT=str(root),
        CAGELEDGER_IACUC_INDEX=str(root / "index.json"),
        TMPDIR=str(root),
        CAGELEDGER_EPHEMERAL_DB="1",
        CAGELEDGER_LOG_PERSISTENCE_ENABLED="0",
        CAGELEDGER_PERFORMANCE_HISTORY_ENABLED="0",
        CAGELEDGER_ADMIN_USERNAME=credentials["username"],
        CAGELEDGER_ADMIN_PASSWORD=credentials["password"],
        DEEPSEEK_API_KEY="",
    )
    log_path = root / "server.log"
    with log_path.open("wb") as log:
        server = subprocess.Popen(
            [sys.executable, "server.py"], env=environment, stdout=log, stderr=subprocess.STDOUT, start_new_session=True
        )
        try:
            client = Client()
            deadline = time.monotonic() + 120
            while True:
                try:
                    health = client.api("/api/health")
                    break
                except (OSError, ValueError):
                    if server.poll() is not None or time.monotonic() > deadline:
                        raise RuntimeError("Exported application did not start") from None
                    time.sleep(1)
            assert health["ok"] and Path(health["database"]).resolve() == database.resolve()
            yield client, health["system"], credentials
        except BaseException:
            sys.stderr.write(log_path.read_text(errors="replace")[-5000:])
            raise
        finally:
            if server.poll() is None:
                os.killpg(server.pid, signal.SIGTERM)
                try:
                    server.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    os.killpg(server.pid, signal.SIGKILL)
                    server.wait(timeout=10)
            assert server.poll() is not None, "Owned server process remained alive"


def check_assets(client):
    web = Path("web-dist")
    home = client.request("/app").decode()
    assert 'id="root"' in home and b"<html" in client.request("/docs/")
    for kind in ("js", "css"):
        asset = re.search(r'(?:src|href)="(/assets/index-[^"]+\.' + kind + r')"', home)
        assert asset and client.request(asset[1]) == (web / asset[1].lstrip("/")).read_bytes()

    compressed = []
    # Bundle names and counts vary. Verify all large JS files and the largest in each tree after code splitting.
    for directory in (web / "assets", web / "docs"):
        scripts = [file for file in directory.rglob("*.js") if file.stat().st_size >= 1024]
        assert scripts, f"No compressed JavaScript available in {directory}"
        largest = max(scripts, key=lambda file: file.stat().st_size)
        for asset in sorted(file for file in scripts if file == largest or file.stat().st_size > 500_000):
            path = "/" + str(asset.relative_to(web))
            headers = {"Accept-Encoding": "gzip"}
            with client.open(path, **headers) as response:
                assert response.status == 200 and response.getheader("Content-Encoding") == "gzip"
                blob = response.read()
                assert gzip.decompress(blob) == asset.read_bytes()
                assert blob == asset.with_name(asset.name + ".gz").read_bytes()
                tag = response.getheader("ETag")
                assert tag
            try:
                with client.open(path, **headers, **{"If-None-Match": tag}):
                    raise AssertionError("Expected a conditional cache hit")
            except urllib.error.HTTPError as error:
                with error:
                    assert error.code == 304 and error.read() == b""
            compressed.append(dict(file=asset.name, bytes=len(blob), conditional=304))
    return compressed


def check_core(client, credentials, scenarios):
    client.reject("/api/bootstrap?scope=summary", None, 401)
    result = {"anonymous_bootstrap": 401}
    if scenarios & {"monthly", "reports", "receipts"}:
        client.reject(REPORT, {"period": MONTH, "section": "overview"}, 401)
        result["anonymous_report"] = 401
    session = client.api("/api/auth/login", credentials)
    assert session["user"]["role"] == "admin"
    result.update(compressed_assets=check_assets(client), home_docs_login=True, assets_verified=True)
    return result


def check_upload(client):
    from PIL import Image

    # Exercise the single-file path without initiating any recognition request.
    fixture = BytesIO()
    Image.new("RGB", (768, 512), (23, 145, 87)).save(fixture, "PNG", compress_level=0)
    binary = fixture.getvalue()
    assert 1024**2 <= len(binary) <= 5 * 1024**2
    [item] = client.upload("/api/intake/recognition-uploads", binary)["items"]
    assert item["name"] == "one.png" and item["mime"] == "image/png" and item["size"] == len(binary)
    assert item["sha256"] == hashlib.sha256(binary).hexdigest() and re.fullmatch("[0-9a-f]{32}", item["uploadId"])
    return dict(single_image_bytes=len(binary), single_image_sha256_verified=True)


def create_room(client, index):
    island = index == 4
    room = dict(
        id=f"sample-{index}",
        name=ROOMS[index][0],
        area="模拟数据",
        roomManager="模拟人员",
        facility="bioisland" if island else "zhujiang",
        defaultSpecies="rabbit" if island else "mouse",
        defaultBillingItem="rabbit" if island else "mouse_standard",
        defaultCustomerType="internal",
        defaultAnimalCount=1,
    )
    client.api("/api/rooms", {"item": room})
    return room


def quantity_sheet(room, index, period):
    _, cages, pi = ROOMS[index]
    island = room["facility"] == "bioisland"
    size = 1 if island else 4
    current = period == MONTH
    opening = cages if current else cages - 3
    rows = [dict(date=period + "-01", cageCount=opening, animalCount=opening * size)]
    if current:
        rows.extend(
            [
                dict(date=period + f"-{index + 2:02}", addedCount=3 * size, addedType="购入", cageCount=opening + 3),
                dict(date=period + f"-{index + 12}", addedCount=2 * size, addedType="分笼", cageCount=opening + 5),
                dict(date=period + f"-{index + 21}", removedCount=3 * size, removedType="取材", cageCount=opening + 2),
                dict(date=period + "-28", removedCount=size, removedType="死亡", cageCount=opening + 1),
            ]
        )
    for n, row in enumerate(rows):
        row["id"] = f"sample-{index}-{period}-row-{n}"
    return dict(
        id=room["id"] + "-" + period,
        roomId=room["id"],
        roomName=room["name"],
        pi=pi,
        iacuc=f"Z202673{index + 1}",
        month=period,
        billingUnit="animal_day" if island else "cage_day",
        animalDetailEnabled=True,
        rows=rows,
    )


def save_sheets(client, annual):
    photo = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAABQAAAAoCAIAAABxU02MAAAAJElEQVR4nO3LMQEAAAgDILV/59nBV/jpJHU15ynLsizLsvw+L/3pA02VPl1RAAAAAElFTkSuQmCC"
    )
    assert photo.startswith(b"\x89PNG")
    periods = ("2026-09", MONTH) if annual else (MONTH,)
    count = 0
    for index in range(len(ROOMS)):
        room = create_room(client, index)
        for period in periods:
            sheet = quantity_sheet(room, index, period)
            if period != MONTH or index != 4:
                review = client.api("/api/husbandry/check", {"sheet": sheet})
                assert review["canConfirm"], review
                sheet["husbandry"] = {"confirm": True, "token": review["token"]}
            saved = client.upload("/api/quantity-sheets", photo, {"sheet": sheet})
            assert saved["item"]["id"] == sheet["id"]
            count += 1
    return count


def report(client, period=MONTH, section="overview", **filters):
    return client.api(REPORT, dict(period=period, section=section, **filters))


def total(data):
    return next(
        row for row in data["sections"][0]["rows"] if row["period"] == data["period"] and row["facility"] == "all"
    )


def check_receipts(client):
    key = "report-demo-202610-37"
    url = "/api/intake-batches"
    batch = dict(
        id=key,
        batchNo="模拟预约-001",
        intakeDate="2026-10-04",
        endDate="2026-10-31",
        roomName=ROOMS[0][0],
        iacuc="Z2026731",
        supplier="模拟供货",
        pi=ROOMS[0][2],
        owner="模拟实验员",
        receiverName="系统管理员",
        species="mouse",
        quantity=100,
        finalCardCount=20,
        suggestedAnimalsPerCage=5,
        suggestedCardCount=20,
        status="pending_print",
        cards=[],
    )
    client.api(url, {"item": batch})

    def current():
        return client.api(url + "/" + key)["item"]

    def batch_args():
        return dict(ids=[key], expectedVersions={key: current()["updatedAt"]})

    unique, rounds = set(), []
    for remaining, count, actual in ((100, 20, 37), (63, 13, 50), (13, 3, 13)):
        form = batch_args()
        pending = client.api(url + "/print-data", form)["items"][0]
        assert pending["quantity"] == remaining and len(pending["cards"]) == count
        codes = [card["qrId"] for card in pending["cards"]]
        assert len(set(codes)) == count and all(codes) and not unique.intersection(codes)
        unique.update(codes)
        client.api(url + "/mark-printed", form)
        again = client.api(url + "/print-data", batch_args())["items"][0]
        assert [card["qrId"] for card in again["cards"]] == codes
        form = dict(**batch_args(), actualReceiptDates={key: "2026-10-04"}, arrivals={key: {"actualQuantity": actual}})
        receipt = client.api(url + "/confirm-receipt", form)["batches"][0]
        assert receipt["remainingQuantity"] == remaining - actual and receipt["finalCardCount"] == 20
        assert receipt["receipts"][-1]["actualQuantity"] == actual and "usedCardCount" not in receipt["receipts"][-1]
        rounds.append([remaining, count, actual, receipt["remainingQuantity"]])
        if actual == 37:
            first = total(report(client))
            assert first["delivered"] == 37 and first["openDeliveries"] == 1 and first["receiptCount"] == 0
            client.reject(url + "/confirm-receipt", form, 409)
            assert current()["remainingQuantity"] == 63
    closed = current()
    assert (closed["status"], closed["quantity"], closed["receivedQuantity"], closed["finalCardCount"]) == (
        "received",
        100,
        100,
        20,
    )
    assert [entry["actualQuantity"] for entry in closed["receipts"]] == [37, 50, 13] and len(unique) == 36
    return dict(
        reprint_verified=True,
        rounds=rounds,
        unique_codes=len(unique),
        retained_reserved_cards=closed["finalCardCount"],
        stale_receipt=409,
    )


def check_monthly(client):
    from openpyxl import load_workbook

    request = dict(view="monthlyCages", period=MONTH, facilities=[], roomIds=[])
    monthly = client.api(REPORT, request)
    assert (monthly["sheetCount"], monthly["recordedDays"], monthly["partialDays"]) == (5, 31, 0)
    assert (monthly["days"][0], monthly["closing"], monthly["cageDays"]) == (99, 104, 3514)
    assert abs(monthly["average"] - 3514 / 31) < 1e-9
    owner = monthly["principals"][0]
    assert (owner["pi"], owner["average"], owner["closing"], owner["cageDays"]) == ("示例甲组", 39, 37, 1209)
    assert abs(owner["share"] - 1209 / 3514) < 1e-9 and abs(sum(p["share"] for p in monthly["principals"]) - 1) < 1e-9
    one = client.api(REPORT, dict(request, roomIds=["sample-0"]))
    assert one["days"] == owner["days"] and one["cageDays"] == 1209 and one["closing"] == 37
    combined = dict(request, facilities=["bioisland", "zhujiang"], roomIds=["sample-0", "sample-4"])
    both = client.api(REPORT, combined)
    assert len(both["principals"]) == 2 and both["closing"] == 46
    client.reject(EXPORT, dict(combined, version=monthly["version"]), 409)
    data = client.request(EXPORT, dict(request, version=monthly["version"]))
    with closing(load_workbook(BytesIO(data), read_only=True)) as wb:
        assert wb.sheetnames == ["负责人汇总", "逐日趋势"]
        assert list(wb.worksheets[0].values)[6][:4] == ("示例甲组", 39, 37, 1209)
        timeline = list(wb.worksheets[1].values)
        assert list(timeline[1][1:]) == monthly["days"]
        assert list(timeline[4][1:]) == owner["days"]
        return dict(
            monthly_cages=dict(
                cageDays=monthly["cageDays"], combined=both["closing"], sheets=len(wb.sheetnames), wrong_scope=409
            )
        )


def check_reports(client, with_receipts):
    from openpyxl import load_workbook

    sheets = {}
    deliveries = (1, 3, 100) if with_receipts else (0, 0, None)
    for period, cage_days, animal_days in [(MONTH, 3514, 13057), (YEAR, 6034, 22687)]:
        summary = report(client, period)
        row = total(summary)
        assert (row["cageDays"], row["animalDays"], row["p95Cages"], row["recordedMaxCages"]) == (
            cage_days,
            animal_days,
            124,
            124,
        )
        assert (row["deliveryOrders"], row["deliveryCount"], row["delivered"]) == deliveries
        assert row["openDeliveries"] == 0
        if period == MONTH:
            assert (row["sheetCount"], row["confirmedSheets"], row["registered"], row["animals"]) == (5, 4, 389, 380)
        else:
            assert row["sheetCount"] == 10 and row["recordedDays"] == 61 and row["missingDays"] > 0
        groups = next(s for s in report(client, period, "support")["sections"] if s["key"] == "support")["rows"]
        assert all(abs(sum(r[k] for r in groups) - 1) < 1e-8 for k in ("cageShare", "animalShare"))
        data = client.request(EXPORT, dict(period=period, version=summary["version"]))
        with closing(load_workbook(BytesIO(data), read_only=True)) as workbook:
            assert len(workbook.sheetnames) == 11 and workbook.sheetnames[0] == "运行简报"
            cover = workbook.worksheets[0]
            assert (cover["A5"].value, cover["F5"].value) == (cage_days, animal_days)
            assert tuple(cover[cell].value for cell in ("A11", "B11", "C11")) == deliveries
            sheets[period] = dict(
                cageDays=cage_days,
                animalDays=animal_days,
                p95Cages=row["p95Cages"],
                worksheets=len(workbook.sheetnames),
            )
    assert total(report(client, pi="示例甲组"))["animalDays"] == 4836
    filtered = report(client, YEAR, pi="示例甲组")
    assert total(filtered)["animalDays"] == 4836 + (36 - 3) * 4 * 30
    assert total(report(client, YEAR))["animalDays"] == 22687
    return dict(reports=sheets, filtered_year_animal_days=total(filtered)["animalDays"])


def run_scenarios(client, credentials, requested):
    scenarios = set(requested) | {"core"}
    assert scenarios <= set(SCENARIOS), "Unknown smoke scenario"
    result = check_core(client, credentials, scenarios)
    if "upload" in scenarios:
        result.update(check_upload(client))
    if "reports" in scenarios:
        before = report(client)
        assert total(before)["sheetCount"] == 0 and total(before)["deliveryCount"] == 0
    if scenarios & {"monthly", "reports"}:
        result["quantity_sheet_uploads"] = save_sheets(client, annual="reports" in scenarios)
    elif "receipts" in scenarios:
        create_room(client, 0)
    if "receipts" in scenarios:
        result.update(check_receipts(client))
    if "monthly" in scenarios:
        result.update(check_monthly(client))
    if "reports" in scenarios:
        client.reject(EXPORT, dict(period=MONTH, version=before["version"]), 409)
        result["stale_export"] = 409
        result.update(check_reports(client, with_receipts="receipts" in scenarios))
    assert client.api("/api/health")["ok"]
    return dict(result, scenarios=sorted(scenarios))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--build", type=int, required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--scenario", choices=SCENARIOS, action="append", default=[])
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Smoke assertions require Python without optimization")
    assert platform.system() == "Linux" and platform.machine() == "aarch64", "Probe did not execute on Linux ARM64"
    assert Path("server.py").is_file() and Path("server_app").is_dir()
    package = json.loads(Path("package.json").read_text())
    assert (package["version"], package["build"]) == (args.version, args.build)
    assert os.environ["CAGELEDGER_REVISION"] == args.revision and re.fullmatch("[0-9a-f]{40}", args.revision)
    with tempfile.TemporaryDirectory(prefix="cageledger-smoke-") as temporary:
        root = Path(temporary)
        with isolated_server(root) as (client, system, credentials):
            assert system["version"] == args.version and str(system["build"]) == str(args.build)
            assert system["revision"] == args.revision
            result = run_scenarios(client, credentials, args.scenario)
    assert not root.exists()
    result.update(
        status="passed",
        platform="linux/arm64",
        version=args.version,
        build=args.build,
        revision=args.revision,
        temporary_directory_removed=True,
    )
    print("CAGELEDGER_RELEASE_SMOKE " + json.dumps(result), flush=True)


if __name__ == "__main__":
    main()
