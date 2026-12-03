"""Synthetic held-out questions and independent answers; never included in model prompts."""

import json
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from unittest.mock import patch

from server_app.persistence.bootstrap import initialize_schema

ADMIN = {"id": "eval-admin", "role": "admin", "active": True}
STAFF = {"id": "eval-staff", "role": "room_admin", "active": True}
DAY = "2026-12-02"


@dataclass(frozen=True)
class Case:
    question: str
    dataset: str
    request: dict
    expected: tuple[tuple, ...]
    # An optional elliptical follow-up equivalent to the independent question.
    previous: str = ""
    follow_up: str = ""


def equals(field, value):
    return {"field": field, "op": "eq", "value": value}


def count(field=None):
    return {"op": "count", "as": "total"} if field is None else {"op": "sum", "field": field, "as": "total"}


CASES = (
    Case(
        "实际到货的那几次里，11月24日确认接收了几笼？",
        "intake_receipts",
        {"filters": [equals("receiptDate", "2026-11-24")], "metrics": [count("cardCount")]},
        ((3,),),
        "把十一月接收的实际到货笼数汇总一下",
        "只看11月24日呢？",
    ),
    Case(
        "已经入房的任务都在哪天进的？",
        "placement_tasks",
        {"select": ["actualMoveInDate"], "filters": [{"field": "actualMoveInDate", "op": "notNull"}]},
        (("2026-11-30",),),
        "列出进驻任务有哪些计划入房日",
        "哪些已经入房，实际是哪天？",
    ),
    Case(
        "把饲养间列一下，我想看各自叫什么。",
        "rooms",
        {"select": ["name"]},
        (("8103",), ("8208",)),
        "现在有几个饲养间？",
        "各自叫什么名字？",
    ),
    Case(
        "帮我看看哪几个检疫批次已经点了整批完成，告诉我批号。",
        "quarantine_batches",
        {"select": ["batchNo"], "filters": [equals("completed", True)]},
        (("Q-42",),),
        "把检疫批次的批号列给我",
        "只留已经整批完成的呢？",
    ),
    Case(
        "巡检那边等复查的异常，最迟哪天该复查？",
        "inspection_findings",
        {
            "filters": [equals("status", "pending_recheck")],
            "metrics": [{"op": "max", "field": "recheckDueDate", "as": "latest"}],
        },
        (("2026-12-08",),),
        "列出巡检异常的复查到期日",
        "只看待复查的，最晚是哪天？",
    ),
    Case(
        "十一月的数量表登记在哪些饲养间？把房间名列出来。",
        "quantity_sheets",
        {"select": ["roomName"], "filters": [equals("month", "2026-11")]},
        (("8103",),),
        "按月列一下数量表上的饲养间",
        "只看11月登记的呢？",
    ),
    Case(
        "核对2026年11月的饲养费，林甲组应缴多少钱？",
        "feeding_fee_monthly",
        {"select": ["payableAmount"], "filters": [equals("month", "2026-11"), equals("pi", "林甲")]},
        ((12.34,),),
        "林甲组2026年11月产生多少饲养费？",
        "应缴是多少？",
    ),
    Case(
        "比较两处设施各自记了多少技术服务费。",
        "technical_service_sheets",
        {"groupBy": ["facility"], "metrics": [count("amount")]},
        (("zhujiang", 37.15), ("bioisland", 18.25)),
        "当前保存的技术服务费总额是多少？",
        "按设施比较一下呢？",
    ),
    Case(
        "把交回来的报销单翻一下，我要单号和登记金额。",
        "billing_reimbursement_forms",
        {"select": ["documentNumber", "amount"]},
        (("FORM-72", 98.62),),
        "交回报销单有多少条？",
        "把每笔的单号和金额列出来呢？",
    ),
    Case(
        "旧台账的历史报销单里，谁是单号 OLD-24 的经费负责人？",
        "legacy_reimbursement_claims",
        {"select": ["owner"], "filters": [equals("documentNumber", "OLD-24")]},
        (("夏乙",),),
        "旧台账里都有哪些历史报销单？",
        "单号OLD-24的经费负责人是哪个？",
    ),
    Case(
        "实验人员目录里，乔丙是哪个部门的？",
        "researchers",
        {"select": ["department"], "filters": [equals("name", "乔丙")]},
        (("示例部门",),),
        "给我看看实验人员登记的部门",
        "乔丙呢？",
    ),
    Case(
        "站内反馈集中在哪些模块，各有几条？",
        "feedback",
        {"groupBy": ["module"], "metrics": [count()]},
        (("reports", 2), ("help", 1)),
        "站内收到几条反馈？",
        "分模块列一下各有几条？",
    ),
    Case(
        "那些已经停用的系统账号都叫什么名字？",
        "system_users",
        {"select": ["displayName"], "filters": [equals("active", False)]},
        (("停用丁",),),
        "系统账号的启用状态都有哪些？",
        "只看已停用的，给我显示姓名。",
    ),
    Case(
        "数据核查的那几次扫描一共记录了多少条发现？",
        "data_quality_scans",
        {"metrics": [count("findingCount")]},
        ((17,),),
        "列出历次数据核查扫描的发现数",
        "这些扫描加起来报了多少条？",
    ),
    Case(
        "2026年10月1日实际接收过多少次？",
        "intake_receipts",
        {"filters": [equals("receiptDate", "2026-10-01")], "metrics": [count()]},
        ((0,),),
    ),
    Case(
        "找一下实验人员目录里姓氏姓名完整等于未登记戊的人，列出部门。",
        "researchers",
        {"select": ["department"], "filters": [equals("name", "未登记戊")]},
        (),
    ),
)


def matches(case, answer):
    """Check source, row cardinality and facts. Aggregate aliases can vary by planner."""
    if answer.get("clarification"):
        return False
    if case.dataset == "feeding_fee_monthly" and (summary := answer.get("summary", {})).get("kind") == "feeding_fee":
        rows = [
            (group["amounts"]["payableAmount"]["completeTotal"],)
            for group in summary["groups"]
            if group["pi"] == "林甲"
        ]
        return summary["period"]["months"] == ["2026-11"] and rows == list(case.expected)
    for result in answer["results"]:
        if (
            result["dataset"] != case.dataset
            or len(result["rows"]) != len(case.expected)
            or result.get("nextOffset") is not None
        ):
            continue
        fields = case.request.get("select", case.request.get("groupBy", []))
        available = {column["key"] for column in result["columns"]}
        if not set(fields) <= available:
            continue
        # The requested group and value must occur on the same row. Extra source
        # columns are useful. Require the exact set of groups, including ties.
        metrics = case.request.get("metrics", [])
        if metrics:
            suffix = {"sum": "合计", "max": "最大值", "count": "计数"}[metrics[0]["op"]]
            candidates = {
                column["key"]
                for column in result["columns"]
                if column["label"].endswith(suffix) and not column["label"].endswith("缺项计数")
            }
        else:
            candidates = {None}
        for metric in candidates:
            rows = [
                tuple(row[key] for key in fields) + ((row[metric],) if metric is not None else ())
                for row in result["rows"]
            ]
            if sorted(rows, key=repr) == sorted(case.expected, key=repr):
                return True
    return False


def create_database(path):
    # Every caller supplies a brand new temporary file. Never reuse a live or populated database.
    path.touch(exist_ok=False)
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.row_factory = sqlite3.Row
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(conn)

        def insert(table, **data):
            fields = ", ".join(data)
            placeholders = ", ".join("?" for _ in data)
            values = [
                json.dumps(value, ensure_ascii=False) if isinstance(value, list | dict) else value
                for value in data.values()
            ]
            conn.execute(f"INSERT INTO {table} ({fields}) VALUES ({placeholders})", values)

        conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ADMIN["id"],))
        for user, name, active in [(STAFF["id"], "管理员己", 1), ("disabled", "停用丁", 0)]:
            insert(
                "users",
                id=user,
                username=user,
                display_name=name,
                password_hash="",
                role="room_admin",
                room_ids=["room-A"],
                active=active,
                created_at=DAY,
                updated_at=DAY,
            )
        for suffix, room in [("A", "8103"), ("B", "8208")]:
            insert("rooms", id=f"room-{suffix}", name=room, payload={"id": f"room-{suffix}", "name": room})
        receipts = [
            {"id": "receipt-a", "actualReceiptDate": "2026-11-24", "cardCount": 3},
            {"id": "receipt-b", "actualReceiptDate": "2026-12-01", "cardCount": 7},
        ]
        insert(
            "intake_batches",
            id="received",
            batch_no="R-11",
            room_name="8103",
            status="received",
            updated_at=DAY,
            payload={"roomName": "8103", "receipts": receipts, "intakePurpose": "housing", "quantity": 99},
        )
        for sequence in (1, 2, 3):
            insert(
                "placement_tasks",
                id=f"task-{sequence}",
                source_batch_id="received",
                source_receipt_id="receipt-a",
                planned_move_in_date="2026-11-30",
                actual_move_in_date="2026-11-30" if sequence == 1 else None,
                status="active" if sequence == 1 else "pending",
                target_room_id="room-A",
                payload={"cardSequence": sequence, "animalCount": 5},
            )
        for batch, completed in [("Q-42", DAY), ("Q-43", "")]:
            insert("quarantine_batches", id=batch, payload={"batchNo": batch, "completedAt": completed}, updated_at=DAY)
        insert(
            "animal_inspections",
            id="inspection",
            room_id="room-A",
            room_name="8103",
            module_codes=[],
            status="submitted",
            catalog_version="test",
            created_by=ADMIN["id"],
            created_by_name="管理员",
            updated_at=DAY,
            snapshot_json={},
            payload={},
        )
        for n, status, due in [(1, "pending_recheck", "2026-12-08"), (2, "resolved", "2026-12-18")]:
            insert(
                "animal_inspection_findings",
                id=f"finding-{n}",
                inspection_id="inspection",
                room_id="room-A",
                module_code="m",
                node_code=f"n-{n}",
                severity=1,
                status=status,
                recheck_due_at=due,
                updated_at=DAY,
                payload={},
            )
        for month, suffix, name in [("2026-11", "A", "8103"), ("2026-10", "B", "8208")]:
            insert(
                "quantity_sheets",
                id="sheet-" + suffix,
                month=month,
                pi="周辛",
                iacuc="Z-12",
                room_id="room-" + suffix,
                room_name=name,
                updated_at=DAY,
                payload={"rows": []},
            )
        for n, facility, amount in [(1, "zhujiang", 2200), (2, "zhujiang", 1515), (3, "bioisland", 1825)]:
            insert(
                "technical_service_sheets",
                id=f"service-{n}",
                month="2026-11",
                iacuc="Z-12",
                pi="周辛",
                facility=facility,
                service_id=f"technical-{n}",
                customer_type="internal",
                total_cents=amount,
                updated_at=DAY,
                creation_signature=str(n),
                created_by=ADMIN["id"],
                payload={},
            )
        insert(
            "billing_workflows",
            id="workflow",
            business_key="bill",
            iacuc="pi",
            month="2026-11",
            source_type="pi_merged_quantity_sheet",
            workflow_status="statement_locked",
            current_version_id="version",
            payload={"pi": "林甲", "reimbursementForms": [{"formNo": "FORM-72", "amount": 98.62}]},
        )
        insert(
            "billing_statement_versions",
            id="version",
            workflow_id="workflow",
            version_no=1,
            version_status="active",
            workflow_status="statement_locked",
            generated_at=DAY,
            payload={"id": "version", "statement": {"id": "statement", "workflowId": "workflow", "totalAmount": 12.34}},
        )
        insert(
            "billing_statement_version_lines",
            id="frozen-line",
            version_id="version",
            line_date="2026-11-01",
            payload={
                "amount": 12.34,
                "cumulative": 12.34,
                "iacucBreakdown": [{"amount": 14.67, "supportAmount": 2.33, "payableAmount": 12.34}],
            },
        )
        insert(
            "reimbursement_claims",
            id="legacy",
            document_number="OLD-24",
            funding_owner="夏乙",
            created_by=ADMIN["id"],
            created_by_name="管理员",
            created_at=DAY,
            updated_at=DAY,
            payload={},
        )
        for n, name, department in [(1, "乔丙", "示例部门"), (2, "唐乙", "另一部门")]:
            insert(
                "researchers",
                id=f"person-{n}",
                account_key=f"account-{n}",
                name=name,
                department=department,
                updated_at=DAY,
                payload={},
            )
        for n, module in [(1, "reports"), (2, "reports"), (3, "help")]:
            insert(
                "feedback",
                id=f"feedback-{n}",
                actor_id=ADMIN["id"],
                request_id=str(n),
                request_hash=str(n),
                title="合成反馈",
                kind="issue",
                module=module,
                description="",
                author="管理员",
                environment={},
                created_at=DAY,
                updated_at=DAY,
                repository="",
            )
        for n, findings in [(1, 8), (2, 9)]:
            insert(
                "data_quality_scans",
                id=f"scan-{n}",
                detector_version="test",
                source_sha256=str(n),
                latest_business_at=DAY,
                scanned_at=DAY,
                finding_count=findings,
                payload={},
            )
