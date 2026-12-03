"""Independent July facility used to check phrasing, business grain, periods and read scopes."""

import json
import sqlite3
from contextlib import closing
from datetime import date
from unittest.mock import patch

from tests.assistant_acceptance_corpus import ADMIN, STAFF

TODAY = date(2026, 7, 9)
PUBLIC, PRIVATE = "facility-visible", "variant-private"
PI = "安禾"


def create_database(path):
    from server_app.persistence.bootstrap import initialize_schema

    path.touch(exist_ok=False)
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.row_factory = sqlite3.Row
        with (
            patch("server_app.persistence.bootstrap.ensure_seed_images"),
            patch("server_app.persistence.bootstrap.archive_upgrade_issues"),
        ):
            initialize_schema(conn)
        conn.execute("UPDATE users SET id=? WHERE role='admin'", (ADMIN["id"],))

        def insert(table, **values):
            args = [json.dumps(v, ensure_ascii=False) if isinstance(v, list | dict) else v for v in values.values()]
            conn.execute(f"INSERT INTO {table} ({', '.join(values)}) VALUES ({','.join('?' for _ in values)})", args)

        day = TODAY.isoformat()
        for key, name, active in [(STAFF["id"], "林影", 1), ("person-off", "雁丙", 0)]:
            insert(
                "users",
                id=key,
                username=key,
                display_name=name,
                password_hash="",
                role="room_admin",
                room_ids=[PUBLIC],
                active=active,
                created_at=day,
                updated_at=day,
            )
        insert(
            "assistant_settings",
            id="default",
            settings_json={"enabled": True, "accessMode": "all_users", "allowedUserIds": [], "allowAllData": False},
            updated_at="2026-07-09T00:00:00+08:00",
        )
        for rid, name in [(PUBLIC, "7306"), (PRIVATE, "8597")]:
            insert(
                "rooms",
                id=rid,
                name=name,
                payload={
                    "id": rid,
                    "name": name,
                    "defaultSpecies": "mouse",
                    "defaultBillingItem": "mouse_standard",
                    "billingProfileConfirmed": True,
                    "billingProfileConfigured": True,
                },
            )
            insert("racks", id=rid + "rack", room_id=rid, name="R", payload={})

        for i, (who, count, room, status) in enumerate(
            [
                (PI, 6, PUBLIC, "active"),
                (PI, 7, PUBLIC, "active"),
                (PI, 5, PUBLIC, "active"),
                (PI, 19, PUBLIC, "ended"),
                ("齐丁", 6, PUBLIC, "active"),
                ("齐丁", None, PUBLIC, "active"),
                ("祁秋", 94, PRIVATE, "active"),
            ]
        ):
            slot = f"slot-{i}"
            insert("cage_slots", id=slot, rack_id=room + "rack", payload={})
            payload = {"animalCount": count} if count is not None else {}
            insert(
                "occupancies",
                id=f"occ-{i}",
                slot_id=slot,
                room_id=room,
                status=status,
                pi=who,
                iacuc="Z808",
                species="mouse",
                payload=payload,
            )

        for rid, room, month, who, entries, iacuc in [
            (PUBLIC, "7306", "2026-06", PI, [("2026-06-03", 8, 12), ("2026-06-29", 5, 23)], "Z808"),
            (PUBLIC, "7306", "2026-07", PI, [("2026-07-06", 5, 21)], "Z808"),
            (PUBLIC, "7306", "2026-04", "齐丁", [("2026-04-24", 2, 9)], "Z120"),
            (PRIVATE, "8597", "2026-05", "祁秋", [("2026-05-16", 2, 94)], "Z240"),
        ]:
            key = month + room
            rows = [
                {"id": f"line{i}", "date": d, "cageCount": c, "animalCount": a} for i, (d, c, a) in enumerate(entries)
            ]
            payload = {
                "id": key,
                "month": month,
                "roomId": rid,
                "roomName": room,
                "pi": who,
                "iacuc": iacuc,
                "initialCageCount": 0,
                "initialAnimalCount": 0,
                "rows": rows,
            }
            insert(
                "quantity_sheets",
                id=key,
                room_id=rid,
                room_name=room,
                month=month,
                pi=who,
                iacuc=iacuc,
                updated_at=day,
                payload=payload,
            )

        for rid, room, batch, d, cages in [
            (PRIVATE, "8597", "A-M2", "2026-05-02", 8),
            (PUBLIC, "7306", "A-M3", "2026-05-21", 5),
            (PUBLIC, "7306", "A-J2", "2026-06-02", 7),
            (PRIVATE, "8597", "A-J5", "2026-06-05", 8),
            (PUBLIC, "7306", "A-JE", "2026-06-22", 6),
            (PUBLIC, "7306", "JX-74", "2026-07-03", 3),
            (PUBLIC, "7306", "JX-51", "2026-07-03", 3),
            (PRIVATE, "8597", "A-Q7", "2026-07-07", 8),
            (PUBLIC, "7306", "A-Q9", "2026-07-09", 9),
            (PRIVATE, "8597", "A-QL", "2026-07-24", 12),
        ]:
            receipt = {"id": "receipt-shared", "actualReceiptDate": d, "cardCount": cages}
            insert(
                "intake_batches",
                id=batch,
                batch_no=batch,
                room_name=room,
                status="received",
                intake_date=d,
                updated_at=day,
                payload={"roomName": room, "receipts": [receipt], "quantity": 88, "intakePurpose": "housing"},
            )
            if batch in {"JX-74", "A-Q7"}:
                for i in range(3):
                    insert(
                        "placement_tasks",
                        id=f"{batch}-task-{i}",
                        source_batch_id=batch,
                        source_receipt_id="receipt-shared",
                        planned_move_in_date="2026-07-04",
                        actual_move_in_date="2026-07-05" if not i else None,
                        status="active" if not i else "pending",
                        target_room_id=rid,
                        payload={"cardSequence": i + 1, "animalCount": 22},
                    )

        for batch, completed in [("KH-81", None), ("KH-33", day)]:
            insert("quarantine_batches", id=batch, payload={"batchNo": batch, "completedAt": completed}, updated_at=day)
        for key, batch, d, method, previous in [
            ("T1", "KH-81", "2026-07-01", "A", ""),
            ("T2", "KH-81", "2026-07-02", "B", ""),
            ("T3", "KH-81", "2026-07-04", "A", "T1"),
            ("T4", "KH-33", "2026-07-04", "C", ""),
        ]:
            insert(
                "quarantine_tests",
                id=key,
                batch_id=batch,
                updated_at=day,
                payload={
                    "method": method,
                    "samplingDate": d,
                    "testDate": d,
                    "retestOf": previous,
                    "state": "completed",
                },
            )
        for key, test in [("RPT-64", "T1"), ("RPT-65", "T3"), ("RPT-67", "T4")]:
            insert(
                "quarantine_reports",
                id=key,
                test_id=test,
                version=1,
                updated_at=day,
                payload={"number": key, "issuedDate": "2026-07-07"},
            )

        insert(
            "animal_inspections",
            id="I21",
            room_id=PUBLIC,
            room_name="7306",
            module_codes=[],
            status="submitted",
            catalog_version="test",
            created_by=ADMIN["id"],
            created_by_name="管理员",
            updated_at=day,
            snapshot_json={},
            payload={},
        )
        for key, d, status in [
            ("FX-A71", "2026-07-11", "pending_recheck"),
            ("FX-B72", "2026-07-11", "pending_recheck"),
            ("FX-C73", "2026-07-20", "pending_recheck"),
            ("FX-D74", "2026-07-02", "pending_recheck"),
            ("FX-E75", "2026-07-04", "pending_recheck"),
            ("FX-F76", None, "pending_recheck"),
            ("FIX-82", "2026-07-10", "resolved"),
        ]:
            insert(
                "animal_inspection_findings",
                id=key,
                inspection_id="I21",
                room_id=PUBLIC,
                module_code="sample",
                node_code=key,
                severity=1,
                status=status,
                recheck_due_at=d,
                updated_at=day,
                payload={},
            )
        for key, finding, kind, actor in [
            ("e1", "FIX-82", "rechecked", "唐秋"),
            ("e2", "FIX-82", "resolved", "陆竹"),
            ("e3", "FX-D74", "rechecked", "克乙"),
        ]:
            insert(
                "animal_inspection_finding_events",
                id=key,
                finding_id=finding,
                event_type=kind,
                actor_id=key,
                actor_name=actor,
                at=day,
                payload={},
            )

        for n, (fac, month, items) in enumerate(
            [
                ("zhujiang", "2026-06", [(2, 5000), (22, 2000)]),
                ("bioisland", "2026-06", [(3, 3700), (17, 5000)]),
                ("zhujiang", "2026-07", [(3, 8500)]),
                ("bioisland", "2026-07", [(8, 2900)]),
                ("zhujiang", "2026-05", [(2, 1800)]),
                ("bioisland", "2026-05", [(3, 1200)]),
                ("bioisland", "2026-04", [(5, 1600)]),
            ]
        ):
            sid = f"svc-{n}"
            insert(
                "technical_service_sheets",
                id=sid,
                month=month,
                iacuc="Z801",
                pi="宋甲",
                facility=fac,
                service_id=sid,
                customer_type="internal",
                total_cents=sum(v for _, v in items),
                updated_at=day,
                creation_signature=sid,
                created_by=ADMIN["id"],
                payload={},
            )
            for dom, cents in items:
                insert("technical_service_rows", sheet_id=sid, date=f"{month}-{dom:02}", quantity=1, amount_cents=cents)

        workflows = {
            "pi": PI,
            "reimbursementForms": [{"formNo": "BACK-61", "amount": 84.18}, {"formNo": "BACK-62", "amount": 68.91}],
        }
        insert(
            "billing_workflows",
            id="wf",
            business_key="wf",
            iacuc="pi",
            month="2026-06",
            source_type="pi_merged_quantity_sheet",
            workflow_status="statement_locked",
            current_version_id="ver",
            payload=workflows,
        )
        insert(
            "billing_statement_versions",
            id="ver",
            workflow_id="wf",
            version_no=1,
            version_status="active",
            workflow_status="statement_locked",
            generated_at="2026-06-30",
            payload={"id": "ver", "statement": {"id": "bill", "workflowId": "wf", "totalAmount": 31.82}},
        )
        insert(
            "billing_statement_version_lines",
            id="fee-line",
            version_id="ver",
            line_date="2026-06-01",
            payload={
                "amount": 31.82,
                "cumulative": 31.82,
                "iacucBreakdown": [{"iacuc": "Z808", "amount": 41.39, "supportAmount": 9.57, "payableAmount": 31.82}],
            },
        )
        insert(
            "reimbursement_claims",
            id="old",
            document_number="BX-93",
            funding_owner="杜乔",
            total_amount=26.61,
            allocated_amount=9.08,
            unallocated_amount=17.53,
            created_by=ADMIN["id"],
            created_by_name="管理员",
            created_at=day,
            updated_at=day,
            payload={},
        )
        for key, name, dept in [("g", "顾辛", "装备部"), ("h", "郭乙", "设备科")]:
            insert("researchers", id=key, account_key=key, name=name, department=dept, updated_at=day, payload={})
        for n in range(63):
            insert(
                "feedback",
                id=f"f{n:02}",
                actor_id=ADMIN["id"],
                request_id=str(n),
                request_hash=str(n),
                title="合成反馈",
                kind="issue",
                module="reports" if n < 45 else "help",
                description="",
                author="管理员",
                environment={},
                created_at=day,
                updated_at=day,
                repository="",
            )
        for n, k in enumerate([16, 3, 8, 7]):
            insert(
                "data_quality_scans",
                id=f"s{n}",
                detector_version="test",
                source_sha256=str(n),
                latest_business_at=day,
                scanned_at=day,
                finding_count=k,
                payload={},
            )


def reference_values(conn):
    """Read stored source facts independently of prompts, query compilation and answer rendering."""

    def scalar(sql, *args):
        return conn.execute(sql, args).fetchone()[0]

    def column(sql, *args):
        return tuple(row[0] for row in conn.execute(sql, args))

    receipts = """ FROM intake_batches, json_each(intake_batches.payload,'$.receipts') r
        WHERE json_extract(r.value,'$.actualReceiptDate') BETWEEN ? AND ? """

    def received(lo, hi):
        return scalar("SELECT count(*)" + receipts, lo, hi)

    def cages(lo, hi):
        return scalar("SELECT sum(json_extract(r.value,'$.cardCount'))" + receipts, lo, hi)

    this, last = received("2026-07-01", "2026-07-09"), received("2026-06-01", "2026-06-09")
    june, may = cages("2026-06-01", "2026-06-30"), cages("2026-05-01", "2026-05-31")

    def service(month):
        return {
            row[0]: row[1]
            for row in conn.execute(
                "SELECT facility,sum(amount_cents)/100.0 FROM technical_service_sheets s "
                "JOIN technical_service_rows r ON r.sheet_id=s.id WHERE r.date BETWEEN ? AND ? GROUP BY facility",
                (month + "-01", month + "-09"),
            )
        }

    cur, prev = service("2026-07"), service("2026-06")
    net = sum(cur.values()) - sum(prev.values())
    fee = json.loads(
        scalar(
            "SELECT l.payload FROM billing_statement_version_lines l JOIN billing_workflows w ON w.current_version_id=l.version_id WHERE w.month='2026-06' AND json_extract(w.payload,'$.pi')=?",
            PI,
        )
    )["iacucBreakdown"][0]

    def stock(field, who):
        return scalar(f"SELECT {field} FROM occupancies WHERE pi=? AND status='active'", who)

    def balance(month, field):
        return scalar(
            "SELECT json_extract(r.value,?) FROM quantity_sheets s JOIN json_each(s.payload,'$.rows') r "
            "WHERE s.month=? AND s.pi=? ORDER BY json_extract(r.value,'$.date') DESC, r.key DESC LIMIT 1",
            "$." + field,
            month,
            PI,
        )

    map_n = stock("count(DISTINCT slot_id)", PI)
    table_n = balance("2026-07", "cageCount")
    tasks = " FROM placement_tasks t JOIN intake_batches b ON t.source_batch_id=b.id WHERE b.batch_no=? AND t.status=?"

    def task(field, status):
        return scalar("SELECT " + field + tasks, "JX-74", status)

    tests = " FROM quarantine_tests t JOIN quarantine_batches b ON t.batch_id=b.id WHERE json_extract(b.payload,'$.batchNo')=?"
    reports = " FROM quarantine_reports r JOIN quarantine_tests t ON r.test_id=t.id JOIN quarantine_batches b ON t.batch_id=b.id WHERE json_extract(b.payload,'$.batchNo')=?"

    def event(state):
        return column(
            "SELECT e.actor_name FROM animal_inspection_finding_events e JOIN animal_inspection_findings f ON f.id=e.finding_id WHERE f.id=? AND e.event_type=?",
            "FIX-82",
            state,
        )

    findings = " FROM animal_inspection_findings WHERE status='pending_recheck' "
    future = findings + " AND recheck_due_at>=? "
    first = scalar("SELECT min(recheck_due_at)" + future, TODAY.isoformat())
    visible = column("SELECT value FROM users u,json_each(u.room_ids) WHERE u.id=?", STAFF["id"])
    assert len(visible) == 1
    old = conn.execute(
        "SELECT unallocated_amount_cents,allocated_amount_cents FROM reimbursement_claims WHERE document_number='BX-93'"
    ).fetchone()

    def tally(key):
        return scalar("SELECT " + key + " FROM data_quality_scans")

    forms = " FROM billing_workflows w,json_each(w.payload,'$.reimbursementForms') r "
    zero = received("2026-07-02", "2026-07-02")
    week_cages = scalar(
        "SELECT sum(json_extract(r.value,'$.cardCount'))" + receipts + " AND room_name='7306'",
        "2026-06-29",
        "2026-07-05",
    )
    assert scalar("SELECT count(*) FROM reception_registrations") == 0
    return {
        "pace": (this - last, this, last),
        "whole": (june - may, june, may),
        "contribution": (net, cur["zhujiang"] - prev["zhujiang"], cur["bioisland"] - prev["bioisland"]),
        "pay-june": (fee["payableAmount"],),
        "gross-june": (fee["amount"],),
        "two-stocks": (map_n, table_n),
        "missing-stock": (
            stock("sum(json_extract(payload,'$.animalCount'))", "齐丁"),
            stock("sum(json_extract(payload,'$.animalCount') is null)", "齐丁"),
        ),
        "batch-pending": (task("count(*)", "pending"),),
        "batch-active": (task("count(*)", "active"),),
        "batch-moved": (task("actual_move_in_date", "active"),),
        "batch-planned": (task("planned_move_in_date", "active"),),
        "qt-count": (scalar("SELECT count(*)" + tests, "KH-81"),),
        "qr-count": (scalar("SELECT count(*)" + reports, "KH-81"),),
        "qr-nos": column("SELECT json_extract(r.payload,'$.number')" + reports + " ORDER BY 1", "KH-81"),
        "event-actor": event("rechecked"),
        "closed-actor": event("resolved"),
        "next-date": (first,),
        "tied": column("SELECT id" + findings + " AND recheck_due_at=? ORDER BY 1", first),
        "last-date": (scalar("SELECT max(recheck_due_at)" + future, TODAY.isoformat()),),
        "overdue": (scalar("SELECT count(*)" + findings + " AND recheck_due_at<?", TODAY.isoformat()),),
        "future-n": (scalar("SELECT count(*)" + future, TODAY.isoformat()),),
        "known-date": (scalar("SELECT count(recheck_due_at)" + findings),),
        "missing-date": (scalar("SELECT count(*)" + findings + " AND recheck_due_at is null"),),
        "zero": (zero,),
        "visible-rooms": column("SELECT name FROM rooms WHERE id=?", visible[0]),
        "visible-sheets": (scalar("SELECT count(*) FROM quantity_sheets WHERE room_id=?", visible[0]),),
        "visible-rooms-n": (len(visible),),
        "page-total": (scalar("SELECT count(*) FROM feedback WHERE status!='deleted'"),),
        "reports-total": (scalar("SELECT count(*) FROM feedback WHERE status!='deleted' AND module='reports'"),),
        "group-revise": tuple(
            conn.execute(
                "SELECT facility,count(*) FROM technical_service_sheets WHERE deleted=0 GROUP BY facility ORDER BY facility DESC"
            )
        ),
        "switch-person": column("SELECT department FROM researchers WHERE name=?", "顾辛"),
        "self-correct": column(
            "SELECT DISTINCT room_name FROM quantity_sheets WHERE month='2026-06' ORDER BY room_name"
        ),
        "ledger-balance": (balance("2026-06", "animalCount"),),
        "fund-left": (old[0] / 100,),
        "fund-used": (old[1] / 100,),
        "disabled": (bool(scalar("SELECT active FROM users WHERE display_name=?", "雁丙")),),
        "quality-n": (tally("sum(finding_count)"),),
        "quality-max": (tally("max(finding_count)"),),
        "quality-scans": (tally("count(*)"),),
        "reimb-sum": (round(scalar("SELECT sum(json_extract(r.value,'$.amount'))" + forms), 2),),
        "reimb-count": (scalar("SELECT count(*)" + forms),),
        "service-month": (
            scalar("SELECT sum(total_cents)/100. FROM technical_service_sheets WHERE month='2026-06' AND deleted=0"),
        ),
        "pending-week": (week_cages, None),
        "day-count": (received("2026-07-03", "2026-07-03"),),
        "day-cages": (cages("2026-07-03", "2026-07-03"),),
        "month-receipts": (this,),
        "prev-receipts": (last,),
        "service-july-to-date": (sum(cur.values()),),
        "service-june-to-date": (sum(prev.values()),),
        "stock-map": (map_n,),
        "stock-ledger": (table_n,),
        "animal-map": (stock("sum(json_extract(payload,'$.animalCount'))", PI),),
    }
