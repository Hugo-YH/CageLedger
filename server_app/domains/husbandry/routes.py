from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlparse

from server_app.db import connect_db
from server_app.domains.administration import audit_event, write_audit_events
from server_app.domains.quantity.application import normalize_quantity_sheet, read_room_payload
from server_app.runtime_logging import log_stage
from server_app.shared import new_id, now_iso
from server_app.shared.concurrency import StaleWriteError, begin_write
from server_app.web.response import JsonResponse
from server_app.web.server import list_database

from . import links, monthly_cages, room_workbook, service, workbook
from .arrivals import candidates


def _download(handler, actor, report, body):
    from server_app.http import send_file_download

    with TemporaryDirectory() as folder:
        period = report["period"]
        monthly = report.get("view") == monthly_cages.VIEW
        title = "月度在养笼数" if monthly else "饲养运行报表"
        details = {k: report[k] for k in ("version", "period", "asOf", "filters")}
        if monthly:
            details["view"] = monthly_cages.VIEW
        if monthly and body.get("layout") == monthly_cages.LAYOUT:
            path, filename, mime, options = room_workbook.room_download(
                report, body, Path(folder), workbook.write_workbook
            )
            title = "饲养月报表"
            details.update(options, filename=filename)
        else:
            if monthly and ("layout" in body or "inventoryDays" in body or "archive" in body):
                raise ValueError("请核对饲养运行数据的导出格式")
            path = Path(folder) / "report.xlsx"
            workbook.write_workbook(report, path)
            filename = f"月度在养笼数_{period}.xlsx" if monthly else f"实验动物饲养运行报表_{period}.xlsx"
            mime = room_workbook.XLSX
        with connect_db() as conn:
            begin_write(conn)
            write_audit_events(
                conn,
                [
                    audit_event(
                        actor,
                        "husbandry.exported",
                        "husbandry_report",
                        new_id("report"),
                        f"{actor['displayName']} 导出 {period} {title}",
                        [],
                        now_iso(),
                        None,
                        details,
                    )
                ],
            )
            conn.commit()
        with path.open("rb") as source:
            send_file_download(handler, source, filename, mime)
    return True


def _report(handler, body, *, export):
    monthly = body.get("view") == monthly_cages.VIEW
    with list_database(handler, connect_db) if monthly else connect_db() as conn:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        if not monthly:
            return service.snapshot(conn, body, export=export)
        build = monthly_cages.prepare_snapshot(conn, body, export=export, room_only=True)
    return build()


def handle(handler, params):
    actor = handler.current_user()
    if not actor:
        return JsonResponse({"error": "请先登录"}, 401)
    handler._actor_id = actor["id"]
    path = urlparse(handler.path)
    action = path.path.split("/")[-1]
    try:
        body = {k: v[0] for k, v in parse_qs(path.query).items()} if action == "purchases" else handler.read_json_body()
        if not isinstance(body, dict):
            raise ValueError("请提供报表参数")
        if action in ("report", "export"):
            with log_stage("husbandry", "report", component="husbandry", slow_only=True):
                report = _report(handler, body, export=action == "export")
            if action == "export":
                with log_stage("husbandry", "export", component="husbandry", slow_only=True):
                    return _download(handler, actor, report, body)
            return JsonResponse(report)
        with connect_db() as conn:
            if action == "isolation":
                result = links.isolation(conn, body, actor)
                conn.commit()
                return JsonResponse(result)
            conn.execute("PRAGMA query_only=ON")
            conn.execute("BEGIN")
            if action == "purchases":
                with log_stage("husbandry", "purchases", component="husbandry", slow_only=True):
                    return JsonResponse(
                        candidates(
                            conn,
                            body.get("month", ""),
                            body.get("iacuc", ""),
                            body.get("roomId", ""),
                            body.get("sheetId", ""),
                        )
                    )
            if action == "check":
                now = now_iso()
                sheet = normalize_quantity_sheet(body, None, now)
                room = read_room_payload(conn, sheet["roomId"]) or {}
                with log_stage("husbandry", "check", component="husbandry", slow_only=True):
                    return JsonResponse(links.prepare(conn, sheet, body, room, actor, now, preview=True))
        raise ValueError("不支持的饲养操作")
    except StaleWriteError as exc:
        return JsonResponse({"error": str(exc)}, 409)
    except ValueError as exc:
        return JsonResponse({"error": str(exc)}, 400)
