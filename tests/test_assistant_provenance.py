import unittest

from server_app.domains.assistant_query.provenance import query_items, with_business_evidence
from server_app.domains.assistant_query.query_evidence import prepare_queries, query_outcome, selected_record_answer


class ProvenanceTests(unittest.TestCase):
    def test_local_aggregate_evidence_points_to_the_actual_table_and_skips_private_probes(self):
        requests = [
            {"dataset": "rooms", "select": ["name"]},
            {
                "dataset": "technical_service_sheets",
                "groupBy": ["facility"],
                "metrics": [{"op": "sum", "field": "amount", "as": "questionTotal"}],
                "filters": [{"field": "month", "op": "eq", "value": "2026-07"}],
            },
        ]
        prepared = prepare_queries("", requests)
        probe = prepared[1]["metrics"][-1]["as"]
        results = [
            {"rows": [{"name": "验收房间"}], "nextOffset": None},
            {"rows": [{"facility": "bioisland", "questionTotal": 37.52, probe: 0}], "nextOffset": None},
        ]
        _, evidence, outbound = query_outcome(prepared, results, output_requests=requests)
        details, fee = evidence["items"]
        self.assertEqual(details["resultIndexes"], [0])
        self.assertNotIn("period", details)
        self.assertEqual(fee["resultIndexes"], [1])
        self.assertEqual(fee["unit"], "元")
        self.assertIn("按设施分组", fee["basis"])
        self.assertIn("2026-07", fee["period"])
        self.assertNotIn("2026-07", str(outbound))
        self.assertNotIn("验收房间", str(outbound))
        self.assertNotIn("37.52", str(outbound))

    def test_related_service_dates_are_local_and_not_confused_with_parent_month(self):
        request = {
            "dataset": "technical_service_sheets",
            "select": ["id"],
            "whereRelated": [
                {"relation": "rows", "filters": [{"field": "date", "op": "in", "value": ["2026-03-02", "2026-03-06"]}]}
            ],
        }
        _, evidence, review = query_outcome([request], [{"rows": [{"id": "example"}], "nextOffset": None}])
        note = evidence["items"][0]
        self.assertIn("服务日期", note["period"])
        self.assertIn("2026-03-02、2026-03-06", note["period"])
        self.assertNotIn("2026-03-02", str(review))

    def test_selected_monetary_component_links_to_the_single_authorized_record(self):
        result = {
            "dataset": "legacy_reimbursement_claims",
            "columns": [{"key": k} for k in ("amount", "allocated", "unallocated")],
            "rows": [{"amount": 19, "allocated": 5, "unallocated": 14}],
        }
        rendered = selected_record_answer("这笔还有多少未分配金额？", {"results": [result]})
        (note,) = rendered["evidence"]["items"]
        self.assertEqual((note["label"], note["unit"], note["resultIndexes"]), ("未分配金额", "元", [0]))

    def test_public_fields_retain_their_own_units(self):
        request = {"dataset": "intake_receipts", "metrics": [{"op": "sum", "field": "cardCount", "as": "total"}]}
        self.assertEqual(query_items(request, 0, "接收了多少笼？", [], [])[0]["unit"], "笼")
        self.assertEqual(query_items(request, 0, "拿到几张笼卡？", [], [])[0]["unit"], "张")

    def test_local_ledger_notes_link_only_to_its_source_and_preserve_missing_balances(self):
        reply = {
            "answer": "5 笼",
            "summary": {
                "kind": "current_animals",
                "source": "quantity_sheets",
                "period": {"month": "2026-03", "asOf": "2026-03-17"},
                "groups": [{"recordedCages": 5, "recordedAnimals": None, "missingCount": 1}],
            },
            "results": [{"dataset": "rooms"}, {"dataset": "quantity_sheets"}],
        }
        evidence = with_business_evidence(reply)["evidence"]
        self.assertEqual(evidence["completeness"], "partial")
        self.assertEqual([i["unit"] for i in evidence["items"]], ["笼", "只"])
        self.assertTrue(all(i["resultIndexes"] == [1] and "2026-03-17" in i["period"] for i in evidence["items"]))
        reply["evidence"] = {"basis": "按来源单独核对", "items": []}
        self.assertIs(with_business_evidence(reply), reply)

    def test_fees_distinguish_ledger_and_frozen_sources(self):
        reply = {
            "summary": {
                "kind": "feeding_fee",
                "period": {"months": ["2026-03", "2026-04"], "cutoff": "2026-04-07"},
                "groups": [
                    {"rows": [{"status": "ready", "source": "frozen"}, {"status": "partial", "source": "live"}]}
                ],
            },
            "results": [{"dataset": "feeding_fee_monthly"}],
        }
        evidence = with_business_evidence(reply)["evidence"]
        self.assertEqual(evidence["completeness"], "partial")
        self.assertEqual(len(evidence["items"]), 3)
        for item in evidence["items"]:
            self.assertIn("数量统计表逐日核算", item["basis"])
            self.assertIn("冻结账单", item["basis"])
            self.assertEqual(item["unit"], "元")
            self.assertIn("2026-04-07", item["period"])
