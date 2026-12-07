import io
import unittest
from decimal import Decimal

import openpyxl

from server_app.domains.billing.monthly_summary import (
    build_monthly_summary_rows,
    build_monthly_summary_xlsx,
    build_pi_reimbursement_context,
)
from server_app.domains.billing.statements import quantity_sheet_statement_lines, quantity_sheet_summary_sources
from server_app.domains.technical_services.summary import merge_service_rows


class MonthlyBillingSummaryTests(unittest.TestCase):
    def setUp(self):
        self.rooms = [
            {
                "id": "room-zj",
                "name": "8101",
                "facility": "zhujiang",
                "defaultSpecies": "mouse",
                "defaultBillingItem": "mouse_standard",
                "defaultCustomerType": "internal",
                "billingProfileConfigured": True,
                "billingProfileConfirmed": True,
            },
            {
                "id": "room-bwd",
                "name": "B201",
                "facility": "bioisland",
                "defaultSpecies": "mouse",
                "defaultBillingItem": "mouse_standard",
                "defaultCustomerType": "internal",
                "billingProfileConfigured": True,
                "billingProfileConfirmed": True,
            },
        ]
        self.applications = {
            "Z2026001": {
                "funding": "伦理经费-001",
                "projectStartDate": "2026-01-01",
                "projectEndDate": "2026-12-31",
            },
            "Z2026002": {
                "funding": "伦理经费-002",
                "projectStartDate": "2026-02-01",
                "projectEndDate": "2026-11-30",
            },
        }

    def test_splits_facilities_and_keeps_zero_amount_sheet(self):
        sheets = [
            sheet("sheet-zj", "Z2026001", "room-zj", "8101", 1),
            sheet("sheet-bwd", "Z2026001", "room-bwd", "B201", 1),
            sheet("sheet-zero", "Z2026002", "room-zj", "8101", 0),
        ]
        rows = build_monthly_summary_rows(
            "2026-06",
            sheets,
            self.rooms,
            self.applications,
            {"张教授": "independent"},
            {"张教授": {"fundBookNo": "本号-01", "reimbursementFormNo": "报销-01"}},
        )
        self.assertEqual(
            {(row["iacuc"], row["facility"]) for row in rows},
            {("Z2026001", "生物岛"), ("Z2026001", "珠江新城"), ("Z2026002", "珠江新城")},
        )
        self.assertTrue(all(row["amount"] == row["supportAmount"] + row["payableAmount"] for row in rows))
        rows_by_iacuc = {row["iacuc"]: row for row in rows if row["iacuc"] == "Z2026002"}
        self.assertEqual(next(row for row in rows if row["iacuc"] == "Z2026001")["funding"], "伦理经费-001")
        self.assertTrue(all(row["species"] == "小鼠" for row in rows))
        self.assertTrue(all(row["fundBookNo"] == "本号-01" for row in rows))
        self.assertEqual(rows_by_iacuc["Z2026002"]["amount"], 0)
        self.assertEqual(rows_by_iacuc["Z2026002"]["payableAmount"], 0)

    def test_issued_rows_use_snapshot_facility_amount_and_application_metadata(self):
        month = "2026-06"
        frozen_sheets = [
            sheet("sheet-old", "Z2026001", "room-bwd", "B201", 11),
            sheet("sheet-zero", "Z2026002", "room-zj", "8101", 0),
        ]
        lines = quantity_sheet_statement_lines(frozen_sheets, 10, self.rooms, self.applications)
        statement = {
            "totalAmount": lines[-1]["cumulative"],
            "monthlySummarySources": quantity_sheet_summary_sources(frozen_sheets, self.rooms, self.applications),
        }
        changed_rooms = [{**room, "facility": "zhujiang", "defaultSpecies": "rat"} for room in self.rooms]
        changed_application = {"Z2026001": {"funding": "新经费", "projectEndDate": "2029-12-31"}}
        rows = build_monthly_summary_rows(
            month,
            [sheet("sheet-old", "Z2026001", "room-bwd", "新房间", 100)],
            changed_rooms,
            changed_application,
            {},
            {"张教授": {"reimbursementFormNo": "报销-实时", "reimbursementAmount": 100}},
            frozen_statements_by_pi={"张教授": (statement, lines)},
        )
        by_iacuc = {row["iacuc"]: row for row in rows}
        old_row = by_iacuc["Z2026001"]
        self.assertEqual(
            (old_row["facility"], old_row["species"], old_row["roomNames"], old_row["funding"]),
            ("生物岛", "小鼠", "B201", "伦理经费-001"),
        )
        self.assertEqual(old_row["projectEndDate"], "2026-12-31")
        self.assertEqual(old_row["payableAmount"], statement["totalAmount"])
        self.assertGreater(old_row["supportAmount"], 0)
        self.assertEqual(by_iacuc["Z2026002"]["payableAmount"], 0)
        self.assertEqual(by_iacuc["Z2026002"]["facility"], "珠江新城")
        self.assertEqual({row["reimbursementFormNo"] for row in rows}, {"报销-实时"})

    def test_legacy_frozen_rows_preserve_amount_and_leave_missing_metadata_blank(self):
        statement = {"iacucs": ["Z2026001", "Z2026002"], "funding": "合并经费", "totalAmount": 18}
        lines = [
            {
                "date": "2026-06-01",
                "iacucBreakdown": [
                    {
                        "iacuc": "Z2026001",
                        "facility": "bioisland",
                        "species": "rabbit",
                        "roomName": "历史房间",
                        "amount": 24,
                        "supportAmount": 6,
                        "payableAmount": 18,
                    }
                ],
            }
        ]
        rows = build_monthly_summary_rows(
            "2026-06", [], self.rooms, self.applications, {}, {}, frozen_statements_by_pi={"张教授": (statement, lines)}
        )
        self.assertEqual(
            {(row["iacuc"], row["facility"], row["payableAmount"]) for row in rows},
            {("Z2026001", "生物岛", 18), ("Z2026002", "未设置设施", 0)},
        )
        self.assertTrue(all(not row["funding"] and not row["projectStartDate"] for row in rows))
        with self.assertRaisesRegex(ValueError, "结算明细和应缴总额不一致"):
            build_monthly_summary_rows(
                "2026-06", [], [], {}, {}, {}, frozen_statements_by_pi={"张教授": (statement, [])}
            )

    def test_fractional_cents_are_allocated_once_and_ties_use_stable_row_order(self):
        statement = {"iacucs": ["Z2026001", "Z2026002"], "totalAmount": 0.01}
        breakdown = [
            {"iacuc": code, "facility": facility, "amount": 0.009, "supportAmount": 0.004, "payableAmount": 0.005}
            for code, facility in (("Z2026002", "bioisland"), ("Z2026001", "zhujiang"))
        ]
        for items in (breakdown, list(reversed(breakdown))):
            with self.subTest(items=items):
                rows = build_monthly_summary_rows(
                    "2026-06",
                    [],
                    [],
                    {},
                    {},
                    {},
                    frozen_statements_by_pi={"张教授": (statement, [{"iacucBreakdown": items}])},
                )
                self.assertEqual([row["payableAmount"] for row in rows], [0.01, 0])
                self.assertEqual([row["supportAmount"] for row in rows], [0.01, 0])
                worksheet = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", rows))).active
                payable = [
                    Decimal(str(worksheet[f"G{i}"].value)) - Decimal(str(worksheet[f"H{i}"].value)) for i in (3, 4)
                ]
                self.assertEqual(sum(payable), Decimal(str(statement["totalAmount"])))
                self.assertEqual(worksheet["I3"].value, "=ROUND(G3-H3,2)")
                self.assertIn("尾差", worksheet["I2"].comment.text)

    def test_invalid_frozen_amounts_cannot_be_exported_as_zero(self):
        statement = {"iacucs": ["Z2026001"], "totalAmount": 0}
        for invalid in (None, False, -1, float("nan"), float("inf")):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "结算金额无效"):
                build_monthly_summary_rows(
                    "2026-06",
                    [],
                    [],
                    {},
                    {},
                    {},
                    frozen_statements_by_pi={
                        "张教授": (
                            statement,
                            [
                                {
                                    "iacucBreakdown": [
                                        {"iacuc": "Z2026001", "amount": 0, "supportAmount": 0, "payableAmount": invalid}
                                    ]
                                }
                            ],
                        )
                    },
                )

    def test_workbook_matches_monthly_summary_columns_and_formula(self):
        rows = build_monthly_summary_rows(
            "2026-06",
            [sheet("sheet-zj", "Z2026001", "room-zj", "8101", 1)],
            self.rooms,
            self.applications,
            {"张教授": "independent"},
            {},
        )
        workbook = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", rows)), data_only=False)
        worksheet = workbook.active
        self.assertEqual(worksheet["A1"].value, "2026年6月实验动物费用汇总")
        self.assertEqual(worksheet["D2"].value, "IACUC编号")
        self.assertEqual(worksheet["I3"].value, "=ROUND(G3-H3,2)")
        self.assertEqual(worksheet["G3"].number_format, "0.00")
        self.assertEqual(worksheet.freeze_panes, "A3")

    def test_invalid_sheet_error_identifies_pi_and_iacuc(self):
        invalid_sheet = sheet("invalid", "", "room-zj", "8101", 1)
        invalid_sheet["pi"] = ""
        with self.assertRaisesRegex(ValueError, r"项目负责人 未填写 / IACUC 未填写：缺少项目负责人"):
            build_monthly_summary_rows(
                "2026-06",
                [invalid_sheet],
                self.rooms,
                self.applications,
                {},
                {},
            )

    def test_expired_iacuc_before_month_marks_month_as_ineligible(self):
        applications = {
            **self.applications,
            "Z2026003": {"funding": "伦理经费-003", "projectEndDate": "2025-12-30"},
        }
        rows = build_monthly_summary_rows(
            "2026-06",
            [sheet("expired", "Z2026003", "room-zj", "8101", 1)],
            self.rooms,
            applications,
            {"张教授": "independent"},
            {},
        )
        self.assertEqual(rows[0]["notes"], "Z2026003 已于 2025-12-30 到期")

    def test_expired_iacuc_during_month_uses_next_day(self):
        applications = {
            **self.applications,
            "Z2026004": {"funding": "伦理经费-004", "projectEndDate": "2026-06-10"},
        }
        rows = build_monthly_summary_rows(
            "2026-06",
            [sheet("expired-in-month", "Z2026004", "room-zj", "8101", 1)],
            self.rooms,
            applications,
            {"张教授": "independent"},
            {},
        )
        self.assertEqual(rows[0]["notes"], "Z2026004 将于 2026-06-10 到期")

    def test_pi_reimbursement_context_uses_workflow_forms_only(self):
        workflows = [
            {
                "signedStatementReturned": True,
                "reimbursementForms": [
                    {"formNo": "报销-A", "amount": 120, "fundingBookNo": "本号-1"},
                    {"formNo": "报销-B", "amount": 80, "fundingBookNo": "本号-1"},
                ],
                "reimbursementFormNote": "已交回",
            }
        ]
        context = build_pi_reimbursement_context(workflows)
        self.assertEqual(context["statementReturned"], "已交回")
        self.assertEqual(context["fundBookNo"], "本号-1")
        self.assertEqual(context["reimbursementFormNo"], "报销-A、报销-B")
        self.assertEqual(context["reimbursementAmount"], 200)
        self.assertEqual(context["notes"], "已交回")

    def test_pi_reimbursement_context_empty_without_registered_forms(self):
        context = build_pi_reimbursement_context([])
        self.assertEqual(context["statementReturned"], "")
        self.assertEqual(context["fundBookNo"], "")
        self.assertEqual(context["reimbursementFormNo"], "")
        self.assertEqual(context["reimbursementAmount"], 0.0)
        self.assertEqual(context["notes"], "")

    def test_pi_reimbursement_context_keeps_statement_returned_without_forms(self):
        context = build_pi_reimbursement_context([{"signedStatementReturned": True}])
        self.assertEqual(context["statementReturned"], "已交回")
        self.assertEqual(context["fundBookNo"], "")
        self.assertEqual(context["reimbursementFormNo"], "")
        self.assertEqual(context["reimbursementAmount"], 0.0)
        self.assertEqual(context["notes"], "")

    def test_pi_reimbursement_context_merges_notes_across_workflows(self):
        context = build_pi_reimbursement_context(
            [
                {"reimbursementForms": [{"formNo": "报销-A", "amount": 10}], "reimbursementFormNote": "备注一"},
                {"reimbursementForms": [{"formNo": "报销-B", "amount": 20}], "reimbursementFormNote": "备注二"},
            ]
        )
        self.assertEqual(context["reimbursementFormNo"], "报销-A、报销-B")
        self.assertEqual(context["reimbursementAmount"], 30)
        self.assertEqual(context["notes"], "备注一；备注二")

    def test_workbook_includes_reimbursement_amount_and_notes_columns(self):
        rows = build_monthly_summary_rows(
            "2026-06",
            [sheet("sheet-zj", "Z2026001", "room-zj", "8101", 1)],
            self.rooms,
            self.applications,
            {"张教授": "independent"},
            {
                "张教授": {
                    "statementReturned": "已交回",
                    "fundBookNo": "本号-01",
                    "reimbursementFormNo": "报销-01",
                    "reimbursementAmount": 12.34,
                    "notes": "报销备注",
                }
            },
        )
        workbook = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", rows)), data_only=False)
        worksheet = workbook.active
        self.assertEqual(worksheet["J2"].value, "结算单")
        self.assertEqual(worksheet["J3"].value, "已交回")
        self.assertEqual(worksheet["M2"].value, "报销金额（元）")
        self.assertEqual(worksheet["N2"].value, "报销备注")
        self.assertEqual(worksheet["M3"].value, 12.34)
        self.assertEqual(worksheet["N3"].value, "报销备注")
        self.assertEqual(worksheet["M3"].number_format, "0.00")
        self.assertEqual({str(item) for item in worksheet.merged_cells.ranges}, {"A1:S1"})
        self.assertEqual(worksheet.auto_filter.ref, "A2:S3")

    def test_workbook_counts_pi_month_reimbursement_once_across_both_fee_types(self):
        reimbursement = {
            "张教授": build_pi_reimbursement_context(
                [
                    {"reimbursementForms": [{"formNo": "饲养-01", "amount": 80}]},
                    {"reimbursementForms": [{"formNo": "服务-01", "amount": 20}]},
                ]
            )
        }
        rows = build_monthly_summary_rows(
            "2026-06",
            [sheet("sheet-bwd", "Z2026001", "room-bwd", "B201", 1)],
            self.rooms,
            self.applications,
            {},
            reimbursement,
        )
        rows = merge_service_rows(
            rows,
            [
                {"pi": "张教授", "iacuc": "Z2026002", "facility": "bioisland", "funding": "经费", "totalAmount": 50},
                {"pi": "张教授", "iacuc": "Z2026002", "facility": "zhujiang", "funding": "经费", "totalAmount": 50},
                {"pi": "李教授", "iacuc": "Z2026003", "facility": "zhujiang", "funding": "经费", "totalAmount": 40},
            ],
            self.applications,
            reimbursement,
        )
        worksheet = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", rows))).active
        paid = [
            (worksheet.cell(index, 2).value, worksheet.cell(index, 3).value, worksheet.cell(index, 13).value)
            for index in range(3, 7)
            if worksheet.cell(index, 13).value is not None
        ]
        self.assertEqual(paid, [("张教授", "珠江新城", 100)])
        self.assertIn("首行", worksheet["M2"].comment.text)

    def test_workbook_preserves_complete_cell_style_matrix(self):
        rows = [
            {
                "pi": "张教授",
                "facility": "珠江新城",
                "iacuc": "Z2026001",
                "funding": "伦理经费-001",
                "species": "小鼠",
                "amount": 100.12,
                "supportAmount": 10.12,
                "payableAmount": 90,
                "statementReturned": "已交回",
                "fundBookNo": "本号-01",
                "reimbursementFormNo": "报销-01",
                "reimbursementAmount": 12.34,
                "reimbursementNotes": "报销备注",
                "projectStartDate": "2026-01-01",
                "projectEndDate": "2026-12-31",
                "notes": "备注",
                "roomNames": "8101",
                "technicalServiceAmount": 2.5,
            },
            {
                "pi": "李教授",
                "facility": "生物岛",
                "iacuc": "Z2026002",
                "funding": "伦理经费-002",
                "species": "大鼠",
                "amount": 200.24,
                "supportAmount": 20.24,
                "payableAmount": 180,
                "statementReturned": "",
                "fundBookNo": "",
                "reimbursementFormNo": "",
                "reimbursementAmount": 0,
                "reimbursementNotes": "",
                "projectStartDate": "2026-02-01",
                "projectEndDate": "2026-11-30",
                "notes": "",
                "roomNames": "B201",
                "technicalServiceAmount": 0,
            },
        ]
        workbook = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", rows)), data_only=False)
        worksheet = workbook.active
        wrapped_columns = {5, 6, 14, 17, 18}
        numeric_columns = {7, 8, 9, 13, 19}

        self.assertEqual(worksheet["A1"].font.name, "Microsoft YaHei")
        self.assertEqual(worksheet["A1"].font.sz, 14)
        self.assertTrue(worksheet["A1"].font.bold)
        self.assertEqual(worksheet["A1"].alignment.horizontal, "center")
        self.assertEqual(worksheet["A1"].alignment.vertical, "center")
        for column in range(1, 20):
            header = worksheet.cell(2, column)
            self.assertEqual(header.font.name, "Microsoft YaHei")
            self.assertEqual(header.font.sz, 10)
            self.assertTrue(header.font.bold)
            self.assertEqual(header.fill.fill_type, "solid")
            self.assertEqual(header.fill.fgColor.rgb, "00D9EAD3")
            self.assertTrue(header.alignment.wrap_text)
            self.assertEqual(header.alignment.horizontal, "center")
            self.assertEqual(header.alignment.vertical, "center")
            self.assertEqual(header.border.left.style, "thin")
            self.assertEqual(header.border.right.style, "thin")
            self.assertEqual(header.border.top.style, "thin")
            self.assertEqual(header.border.bottom.style, "thin")
            for row in range(3, 5):
                cell = worksheet.cell(row, column)
                self.assertEqual(cell.font.name, "Microsoft YaHei")
                self.assertEqual(cell.font.sz, 10)
                self.assertFalse(cell.font.bold)
                self.assertEqual(cell.alignment.horizontal, "center")
                self.assertEqual(cell.alignment.vertical, "center")
                self.assertEqual(bool(cell.alignment.wrap_text), column in wrapped_columns)
                self.assertEqual(cell.number_format, "0.00" if column in numeric_columns else "General")
                self.assertEqual(cell.border.left.style, "thin")
                self.assertEqual(cell.border.right.style, "thin")
                self.assertEqual(cell.border.top.style, "thin")
                self.assertEqual(cell.border.bottom.style, "thin")
        self.assertEqual(worksheet["I3"].data_type, "f")
        self.assertEqual(worksheet["I4"].data_type, "f")
        self.assertEqual(worksheet["A3"].data_type, "n")
        self.assertEqual(worksheet["A4"].data_type, "n")
        self.assertEqual(worksheet.row_dimensions[1].height, 28)
        self.assertEqual(worksheet.row_dimensions[2].height, 36)
        self.assertEqual(worksheet.row_dimensions[3].height, 24)
        self.assertEqual(worksheet.row_dimensions[4].height, 24)
        self.assertEqual(worksheet.column_dimensions["A"].width, 9)
        self.assertEqual(worksheet.column_dimensions["S"].width, 19)
        self.assertEqual({str(item) for item in worksheet.merged_cells.ranges}, {"A1:S1"})
        self.assertEqual(worksheet.freeze_panes, "A3")
        self.assertEqual(worksheet.auto_filter.ref, "A2:S4")
        self.assertTrue(workbook.calculation.fullCalcOnLoad)
        self.assertTrue(workbook.calculation.forceFullCalc)

    def test_empty_workbook_keeps_the_original_two_row_shape(self):
        workbook = openpyxl.load_workbook(io.BytesIO(build_monthly_summary_xlsx("2026-06", [])), data_only=False)
        worksheet = workbook.active

        self.assertEqual(worksheet.max_row, 2)
        self.assertEqual(worksheet.max_column, 19)
        self.assertEqual(worksheet.calculate_dimension(), "A1:S2")
        self.assertEqual(worksheet.auto_filter.ref, "A2:S2")
        self.assertEqual(worksheet.row_dimensions[1].height, 28)
        self.assertEqual(worksheet.row_dimensions[2].height, 36)
        self.assertNotIn(3, worksheet.row_dimensions)
        self.assertEqual({str(item) for item in worksheet.merged_cells.ranges}, {"A1:S1"})
        self.assertEqual(worksheet.freeze_panes, "A3")


def sheet(sheet_id, iacuc, room_id, room_name, cages):
    return {
        "id": sheet_id,
        "month": "2026-06",
        "iacuc": iacuc,
        "pi": "张教授",
        "roomId": room_id,
        "roomName": room_name,
        "initialCageCount": cages,
        "initialAnimalCount": 0,
        "rows": [],
    }


if __name__ == "__main__":
    unittest.main()
