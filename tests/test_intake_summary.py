import copy
import json
import sqlite3
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph

from server_app.domains.intake import reporting, summary
from server_app.domains.intake.read_service import statistics_data
from server_app.persistence.intake_identifiers import ensure_intake_identifier_schema
from server_app.repositories.entities import upsert_intake_batch
from server_app.shared.concurrency import StaleWriteError
from server_app.web import intake_reads, intake_summary


def reservation(index=1, **overrides):
    return {
        "id": f"summary-{index}",
        "batchNo": f"（Z2026001）202610{index:04d}",
        "purchaseOrderNo": f"PO-{index}",
        "iacuc": "Z2026001",
        "owner": "预约人",
        "pi": "项目负责人",
        "supplier": "实验供应单位",
        "strainRaw": "C57 <原文> & ICR",
        "strainStandard": "标准化品系",
        "species": "mouse",
        "sex": "雌雄各半",
        "quantity": 6,
        "finalCardCount": 2,
        "intakeDate": "2026-10-12",
        "roomName": "8105",
        "status": "pending_print",
        "updatedAt": "2026-10-10T10:00:00",
        "husbandryDays": 30,
        "notes": "请核对耳标\n保持分笼",
        "rawMessage": "预约原文含8周龄，20–22克\n下午送达",
        **overrides,
    }


def paragraphs(document):
    return [Paragraph(element, document) for element in document.element.body.xpath(".//w:p")]


def document_text(document):
    return "\n".join(p.text for p in paragraphs(document))


class IntakeSummaryTests(unittest.TestCase):
    def word(self, entries, end_date="2026-10-12"):
        return Document(
            BytesIO(
                summary.generate(
                    {
                        "startDate": "2026-10-12",
                        "endDate": end_date,
                        "batches": reporting.project_batches(self.conn, entries),
                    }
                )
            )
        )

    def test_supplier_priority_groups_each_company_within_date_and_room_without_mutating_entries(self):
        entries = [
            reservation(1, roomName="8101", supplier="广东药康", status="printed"),
            reservation(2, roomName="8101", supplier="其他A供应商"),
            reservation(3, roomName="8101", supplier="江苏集萃药康生物科技股份有限公司"),
            reservation(4, roomName="8101", supplier="其他B供应商"),
            reservation(5, roomName="8101", supplier="广东药康生物科技有限公司", status="received"),
            reservation(6, roomName="8101", supplier="其他A供应商"),
            reservation(7, roomName="8101", supplier="江苏集萃"),
            reservation(8, roomName="8100", supplier="广东药康"),
            reservation(9, roomName="8101", supplier="江苏集萃", intakeDate="2026-10-13"),
            reservation(10, roomName="8101", supplier=""),
        ]
        original = copy.deepcopy(entries)
        document = self.word(entries, "2026-10-13")
        batch_numbers = [table.rows[0].cells[-1].text.removeprefix("批次号：") for table in document.tables]
        expected_indices = [8, 3, 7, 1, 5, 2, 6, 4, 10, 9]
        self.assertEqual(batch_numbers, [reservation(index)["batchNo"] for index in expected_indices])
        self.assertEqual(entries, original)
        content = document_text(document)
        self.assertIn("江苏集萃药康生物科技股份有限公司", content)
        self.assertIn("广东药康生物科技有限公司", content)

    def test_direct_sampling_is_included_without_room_and_grouped_separately(self):
        direct = reservation(
            10, intakePurpose="direct_sampling", roomName="", status="pending_receipt", finalCardCount=0
        )
        received = reservation(11, intakePurpose="direct_sampling", roomName="", status="received", finalCardCount=0)
        housing = reservation(12, roomName="8103", status="printed")
        for item in (direct, received, housing):
            upsert_intake_batch(self.conn, item)
        before = self.conn.total_changes
        snapshot = summary.snapshot(self.conn, "2026-10-12", "2026-10-12")
        document = Document(BytesIO(summary.generate(snapshot)))
        content = document_text(document)
        self.assertIn("共 3 批", content)
        for item in (direct, received, housing):
            self.assertIn(item["batchNo"], content)
        self.assertIn("｜直接取材·无需笼卡·待接收｜", content)
        self.assertIn("｜直接取材·无需笼卡·已接收｜", content)
        self.assertIn("｜已打印｜", content)
        self.assertNotIn("房间未填写", content)
        groups = [p.text for p in document.paragraphs if p.text in ("8103", "直接取材")]
        self.assertEqual(groups, ["8103", "直接取材"])
        self.assertEqual(len(document.tables), 3)
        self.assertEqual(self.conn.total_changes, before)

    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("""CREATE TABLE intake_batches (
            id TEXT PRIMARY KEY, batch_no TEXT, iacuc TEXT, supplier TEXT, pi TEXT, owner TEXT,
            quantity INTEGER, card_count INTEGER, room_name TEXT, intake_date TEXT,
            status TEXT, updated_at TEXT, payload TEXT)""")
        ensure_intake_identifier_schema(self.conn)
        self.conn.execute("CREATE INDEX idx_intake_date ON intake_batches(intake_date)")
        self.conn.execute("CREATE TABLE experiment_applications (payload TEXT, imported_at TEXT)")
        self.add_project("Z2026001", "索引项目负责人")
        self.addCleanup(self.conn.close)

    def add_project(self, code, pi):
        self.conn.execute(
            "INSERT INTO experiment_applications (payload, imported_at) VALUES (?, ?)",
            (json.dumps({"iacuc": code, "pi": pi}), "2026-10-10T10:00:00"),
        )

    def test_interval_includes_both_days_and_all_statuses_without_page_limit_or_writes(self):
        for index in range(125):
            upsert_intake_batch(
                self.conn, reservation(index, status=["draft", "pending_print", "printed", "received"][index % 4])
            )
        upsert_intake_batch(self.conn, reservation(200, intakeDate="2026-10-13", roomName="8103"))
        for index, day in [(201, "2026-10-11"), (202, "2026-10-14"), (203, "")]:
            upsert_intake_batch(self.conn, reservation(index, intakeDate=day))
        changes = self.conn.total_changes
        before = [tuple(row) for row in self.conn.execute("SELECT * FROM intake_batches")]
        snapshot = summary.snapshot(self.conn, "2026-10-12", "2026-10-13")
        self.assertEqual(len(snapshot["batches"]), 126)
        self.assertEqual(snapshot["batches"][-1]["id"], "summary-200")
        summary.generate(snapshot)
        self.assertEqual(changes, self.conn.total_changes)
        self.assertEqual(before, [tuple(row) for row in self.conn.execute("SELECT * FROM intake_batches")])
        plan = self.conn.execute(
            "EXPLAIN QUERY PLAN SELECT payload FROM intake_batches WHERE intake_date >= ? AND intake_date <= ?",
            ("2026-10-12", "2026-10-13"),
        ).fetchall()
        self.assertIn("idx_intake_date", " ".join(row["detail"] for row in plan))

    def test_invalid_or_empty_intervals_fail_before_generating_a_blank_document(self):
        for start, end in [
            ("", "2026-10-12"),
            ("20261012", "2026-10-13"),
            ("2026-02-30", "2026-10-13"),
            ("2026-10-13", "2026-10-12"),
            ("2026-10-12' OR 1=1", "2026-10-13"),
        ]:
            with self.subTest(start=start), self.assertRaises(ValueError):
                summary.snapshot(self.conn, start, end)
        with self.assertRaisesRegex(ValueError, "没有预约接收批次"):
            summary.snapshot(self.conn, "2026-10-12", "2026-10-13")

    def test_word_preserves_reservation_details_and_blanks_and_groups_by_date_room(self):
        entries = [
            reservation(3, intakeDate="2026-10-13"),
            reservation(2, roomName="8105", status="received"),
            reservation(1, roomName="8103", quantity=0, husbandryDays=0),
        ]
        original = copy.deepcopy(entries)
        document = self.word(entries, "2026-10-13")
        content = document_text(document)
        for value in [
            "共 3 批",
            "项目负责人：索引项目负责人 · 实验负责人：预约人",
            "标准化品系",
            "数量：0",
            "Z2026001",
            "｜已接收｜",
        ]:
            self.assertIn(value, content)
        self.assertNotIn("C57 <原文> & ICR", content)
        self.assertIn("｜未打印｜", content)
        for removed in (
            "预约原文：",
            "8周龄",
            "签收：",
            "实收数量：",
            "IACUC",
            "笼数",
            "动物种类",
            "性别",
            "饲养天数",
            "预约备注",
            "请核对耳标",
        ):
            self.assertNotIn(removed, content)
        self.assertNotIn("✔", content)
        self.assertLess(content.index("PO-1"), content.index("PO-2"))
        self.assertLess(content.index("PO-2"), content.index("PO-3"))
        self.assertEqual(entries, original)
        self.assertEqual(len(document.tables), 3)
        self.assertAlmostEqual(document.sections[0].page_width.mm, 210, places=1)
        self.assertAlmostEqual(document.sections[0].page_height.mm, 297, places=1)
        self.assertEqual(document.sections[0]._sectPr.find(qn("w:docGrid")).get(qn("w:type")), "default")
        self.assertEqual(document.styles["Normal"].element.rPr.rFonts.get(qn("w:eastAsia")), "微软雅黑")
        for p in document.paragraphs:
            if p.text.startswith("□ "):
                self.assertIn(p.paragraph_format.left_indent, (None, 0))
                self.assertTrue(p.paragraph_format.keep_with_next)
                self.assertTrue(p.paragraph_format.keep_together)
                self.assertEqual(p._p.pPr.find(qn("w:shd")).get(qn("w:fill")), "F3D8C4")
                self.assertFalse(p._p.xpath(".//w:rPr/w:shd"))
                tab = p._p.pPr.find(qn("w:tabs"))[0]
                self.assertEqual(tab.get(qn("w:val")), "right")
                self.assertAlmostEqual(int(tab.get(qn("w:pos"))), 10205, delta=2)
                self.assertTrue(p.runs[-1].text.startswith("\t｜"))
        self.assertEqual([p.text for p in document.paragraphs].count("8103"), 1)
        room = next(p for p in document.paragraphs if p.text == "8103")
        self.assertIn(room.paragraph_format.left_indent, (None, 0))
        self.assertEqual(room._p.pPr.find(qn("w:shd")).get(qn("w:fill")), "CED1E9")
        self.assertNotIn("饲养房间", content)

    def test_detail_rows_use_fixed_half_and_third_widths_without_borders_or_fixed_heights(self):
        item = reservation(supplier="很长的供应商名称" * 8, strainRaw="长品系名称" * 8, strainStandard="-")
        document = self.word([item])
        table = document.tables[0]
        self.assertFalse(table.autofit)
        indent = int(table._tbl.tblPr.find(qn("w:tblInd")).get(qn("w:w")))
        width = int(table._tbl.tblPr.find(qn("w:tblW")).get(qn("w:w")))
        self.assertAlmostEqual(indent, 283, delta=1)
        self.assertAlmostEqual(width, 9921, delta=1)
        self.assertAlmostEqual(indent + width, 10205, delta=2)
        self.assertEqual([len(row._tr.tc_lst) for row in table.rows], [2, 3])
        for row, span in zip(table.rows, (3, 2), strict=True):
            widths = [int(cell.tcPr.tcW.get(qn("w:w"))) for cell in row._tr.tc_lst]
            self.assertEqual(len(set(widths)), 1)
            self.assertAlmostEqual(sum(widths), int(table._tbl.tblPr.find(qn("w:tblW")).get(qn("w:w"))), delta=2)
            self.assertTrue(all(cell.tcPr.gridSpan.val == span for cell in row._tr.tc_lst))
            self.assertFalse(row._tr.xpath("./w:trPr/w:trHeight"))
        self.assertTrue(all(edge.get(qn("w:val")) == "nil" for edge in table._tbl.tblPr.find(qn("w:tblBorders"))))
        self.assertIn(item["supplier"], document_text(document))
        self.assertIn(item["strainRaw"], document_text(document))

    def test_missing_fields_are_not_invented_and_xml_control_characters_are_removed(self):
        item = reservation(
            owner="",
            pi="",
            iacuc="UNKNOWN",
            quantity=None,
            strainRaw="",
            strainStandard="备用品系",
            supplier="合法\x00文本\x0b\ud800",
            rawMessage="",
            finalCardCount=None,
        )
        document = self.word([item])
        content = document_text(document)
        for value in ["项目负责人：待确认", "项目汇总表未找到该 IACUC", "数量：未填写", "备用品系", "合法文本"]:
            self.assertIn(value, content)
        self.assertNotIn("预约原文：", content)

    def test_field_labels_are_bold_but_values_with_colons_and_line_breaks_stay_normal(self):
        item = reservation(
            purchaseOrderNo="PO202610005",
            strainRaw="品系：A <B>",
            strainStandard="",
            supplier="供应商：按预约原样记录\n第二行供应商",
            project="示例项目",
            receiverName="示例接收人",
            vetPhone="020-12345678",
            notes="供应商：按预约原样记录\n第二行备注",
        )
        document = self.word([item])
        details = [p for p in paragraphs(document) if any(run.bold is False for run in p.runs)]
        labels = {run.text for p in details for run in p.runs if run.bold}
        self.assertEqual(
            labels,
            {
                "采购单号",
                "批次号",
                "供应商",
                "品系",
                "数量",
            },
        )
        for value in ("：PO202610005", "：品系：A <B>", "：供应商：按预约原样记录\n第二行供应商"):
            run = next(run for p in details for run in p.runs if run.text == value)
            self.assertFalse(run.bold)
        for removed in ("项目名称", "示例项目", "接收人", "示例接收人", "兽医电话", "020-12345678", "饲养房间"):
            self.assertNotIn(removed, document_text(document))

    def test_batch_layout_is_built_once_per_export_and_never_carries_record_values(self):
        first = reservation(1, purchaseOrderNo="仅第一批", owner="实验甲", status="printed")
        second = reservation(2, purchaseOrderNo="", owner="实验乙", status="received", quantity=0)
        with patch.object(summary, "_batch_layout", wraps=summary._batch_layout) as layout:
            combined = self.word([first, second])
            self.assertEqual(layout.call_count, 1)
            single = self.word([second])
            self.assertEqual(layout.call_count, 2)
        self.assertIn("仅第一批", combined.tables[0].cell(0, 0).text)
        self.assertEqual(combined.tables[1].cell(0, 0).text, "采购单号：未填写")
        self.assertEqual(combined.tables[1].cell(1, 5).text, "数量：0只")
        self.assertEqual(combined.tables[1]._tbl.xml, single.tables[0]._tbl.xml)
        self.assertNotIn("仅第一批", document_text(single))
        self.assertNotIn("实验甲", document_text(single))
        self.assertIn("实验乙", document_text(single))
        self.assertNotIn("已打印", document_text(single))
        self.assertIn("已接收", document_text(single))

    def test_template_contains_only_blank_layout_and_all_status_tags_are_exported(self):
        template = Document(summary.TEMPLATE)
        self.assertFalse(template.paragraphs)
        self.assertEqual(template.core_properties.author, "CageLedger")
        with ZipFile(summary.TEMPLATE) as archive:
            self.assertFalse(
                any("media/" in name or "custom.xml" in name or "comments" in name for name in archive.namelist())
            )
        entries = [reservation(i, status=status) for i, status in enumerate(summary.STATUS_LABELS)]
        document = self.word(entries)
        content = document_text(document)
        for label in summary.STATUS_LABELS.values():
            self.assertIn(f"｜{label}｜", content)

    def test_handler_rejects_anonymous_and_allows_list_roles_with_private_word_download(self):
        handler = Mock(path="/api/intake-batches/summary.docx?startDate=2026-10-12&endDate=2026-10-12")
        handler.require_user.return_value = None
        with patch.object(intake_summary, "connect_db") as connect:
            self.assertTrue(intake_summary.handle(handler, "/api/intake-batches/summary.docx"))
            connect.assert_not_called()
        handler.send_download.assert_not_called()
        upsert_intake_batch(self.conn, reservation())
        self.conn.commit()
        for role in ("admin", "room_admin"):
            handler.require_user.return_value = {"role": role, "roomIds": []}
            with patch.object(intake_summary, "connect_db", return_value=self.conn):
                self.assertTrue(intake_summary.handle(handler, "/api/intake-batches/summary.docx"))
            data, name, mime = handler.send_download.call_args.args
            self.assertEqual(name, "接收汇总_2026-10-12_2026-10-12.docx")
            self.assertEqual(mime, summary.DOCX_MIME)
            self.assertTrue(Document(BytesIO(data)).paragraphs)
        handler.path = "/api/intake-batches/summary.docx?startDate=bad"
        self.assertTrue(intake_summary.handle(handler, "/api/intake-batches/summary.docx"))
        self.assertEqual(handler.send_json.call_args.args[1], 400)
        self.assertFalse(intake_summary.handle(handler, "/api/intake-batches"))

    def test_selection_requires_current_versions_and_shares_word_projection(self):
        present = reservation(1, iacuc=" z2026001 ")
        conflict = reservation(2, iacuc="Z2026002", strainStandard="-", strainRaw="历史品系")
        unresolved = reservation(3, iacuc="", strainStandard="", strainRaw="-")
        for item in (present, conflict, unresolved):
            upsert_intake_batch(self.conn, item)
        self.add_project("Z20260010", "前缀类似的项目")
        for _ in range(80):
            self.add_project("Z2026002", "负责人甲")
        self.add_project("Z2026002", "负责人乙")
        actor = {"id": "staff"}
        body = {
            "ids": [conflict["id"], present["id"], unresolved["id"]],
            "expectedVersions": {item["id"]: item["updatedAt"] for item in (present, conflict, unresolved)},
        }
        before = self.conn.total_changes
        statistics = statistics_data(self.conn, actor, body)["items"]
        word = summary.snapshot(self.conn, "2026-10-12", "2026-10-12")["batches"]
        self.assertEqual([item["id"] for item in statistics], body["ids"])
        self.assertEqual(
            {item["id"]: item["reporting"] for item in statistics}, {item["id"]: item["reporting"] for item in word}
        )
        self.assertEqual(statistics[0]["reporting"]["pi"], "")
        self.assertIn("不唯一", statistics[0]["reporting"]["issue"])
        self.assertEqual(statistics[0]["reporting"]["strain"], "历史品系")
        self.assertEqual(
            statistics[1]["reporting"], {"iacuc": "Z2026001", "pi": "索引项目负责人", "strain": "标准化品系"}
        )
        self.assertEqual(statistics[2]["reporting"], {"iacuc": "", "pi": "", "issue": "IACUC 未填写", "strain": ""})
        self.assertNotIn("owner", statistics[0])
        self.assertNotIn("rawMessage", statistics[0])
        with self.assertRaises(ValueError):
            statistics_data(self.conn, actor, {"ids": body["ids"]})
        with self.assertRaises(LookupError):
            statistics_data(self.conn, actor, {"ids": ["removed"], "expectedVersions": {"removed": "old"}})
        with self.assertRaises(StaleWriteError):
            statistics_data(self.conn, actor, {**body, "expectedVersions": dict.fromkeys(body["ids"], "old")})
        self.assertEqual(self.conn.total_changes, before)

    def test_word_uses_legacy_index_only_if_no_import_and_never_uses_batch_pi(self):
        item = reservation(pi="预约旧姓名")
        with TemporaryDirectory() as directory:
            data_path = Path(directory) / "data.json"
            legacy_path = Path(directory) / "legacy.json"
            legacy_path.write_text(json.dumps([{"iacuc": item["iacuc"], "pi": "历史索引负责人"}]), encoding="utf-8")
            with patch.multiple(reporting, IACUC_INDEX_PATH=data_path, LEGACY_IACUC_INDEX_PATH=legacy_path):
                modern = document_text(self.word([item]))
                self.assertIn("索引项目负责人", modern)
                self.assertNotIn("历史索引负责人", modern)
                self.conn.execute("DELETE FROM experiment_applications")
                historical = document_text(self.word([item]))
                self.assertIn("历史索引负责人", historical)
                self.assertNotIn("预约旧姓名", historical)

    def test_statistics_handler_requires_a_user_and_reports_stale_selection(self):
        handler = Mock()
        handler.current_user.return_value = None
        with patch.object(intake_reads, "connect_db") as connect:
            self.assertEqual(intake_reads.intake_statistics_data_handler(handler, {}).status, 401)
            connect.assert_not_called()
        item = reservation()
        upsert_intake_batch(self.conn, item)
        self.conn.commit()
        handler.current_user.return_value = {"id": "staff", "role": "room_admin"}
        handler.read_json_body.return_value = {"ids": [item["id"]], "expectedVersions": {item["id"]: "outdated"}}
        with patch.object(intake_reads, "connect_db", return_value=self.conn):
            self.assertEqual(intake_reads.intake_statistics_data_handler(handler, {}).status, 409)

    def test_statistics_keeps_its_batch_and_project_reads_in_one_snapshot(self):
        item = reservation()
        upsert_intake_batch(self.conn, item)
        self.conn.commit()
        with (
            TemporaryDirectory() as directory,
            closing(sqlite3.connect(Path(directory) / "intake.sqlite3")) as reader,
            closing(sqlite3.connect(Path(directory) / "intake.sqlite3")) as writer,
        ):
            self.conn.backup(writer)
            writer.execute("PRAGMA journal_mode=WAL")
            reader.row_factory = sqlite3.Row
            lookup = reporting.read_principal_candidates

            def commit_before_index_read(*args):
                with writer:
                    writer.execute(
                        "UPDATE experiment_applications SET payload = ?",
                        (json.dumps({"iacuc": item["iacuc"], "pi": "重新导入的负责人"}),),
                    )
                return lookup(*args)

            handler = Mock()
            handler.current_user.return_value = {"id": "staff"}
            handler.read_json_body.return_value = {
                "ids": [item["id"]],
                "expectedVersions": {item["id"]: item["updatedAt"]},
            }
            with patch.object(intake_reads, "connect_db", return_value=reader):
                with patch.object(reporting, "read_principal_candidates", side_effect=commit_before_index_read):
                    original = intake_reads.intake_statistics_data_handler(handler, {}).payload
                fresh = intake_reads.intake_statistics_data_handler(handler, {}).payload
            self.assertEqual(original["items"][0]["reporting"]["pi"], "索引项目负责人")
            self.assertEqual(fresh["items"][0]["reporting"]["pi"], "重新导入的负责人")


if __name__ == "__main__":
    unittest.main()
