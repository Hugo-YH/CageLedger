"""Exercise the image probe's selection boundary without an image, a live server or a prepared web-dist."""

import unittest
from unittest.mock import Mock, call, patch

from scripts import release_smoke_probe as probe


class ImageScenariosTests(unittest.TestCase):
    def setUp(self):
        self.client = Mock(spec=probe.Client)
        self.client.api.side_effect = self.handle_api
        self.client.upload.side_effect = self.save_sheet
        self.periods = []
        self.enterContext(patch.object(probe, "check_assets", return_value=[]))

    def handle_api(self, path, payload=None):
        if path == "/api/auth/login":
            return {"user": {"role": "admin"}}
        if path == "/api/health":
            return {"ok": True}
        if path == "/api/rooms":
            return {}
        if path == "/api/husbandry/check":
            return {"canConfirm": True, "token": "test"}
        if path == probe.REPORT:
            row = {"period": probe.MONTH, "facility": "all", "sheetCount": 0, "deliveryCount": 0}
            return {"period": probe.MONTH, "sections": [{"rows": [row]}], "version": "empty"}
        self.fail(f"Unexpected request: {path}")

    def save_sheet(self, path, binary, payload):
        self.assertEqual(path, "/api/quantity-sheets")
        self.periods.append(payload["sheet"]["month"])
        return {"item": payload["sheet"]}

    def test_core_is_always_run_and_makes_no_business_writes(self):
        result = probe.run_scenarios(self.client, {}, [])
        self.assertEqual(result["scenarios"], ["core"])
        self.assertEqual(self.client.api.call_args_list, [call("/api/auth/login", {}), call("/api/health")])
        self.client.reject.assert_called_once_with("/api/bootstrap?scope=summary", None, 401)
        self.client.upload.assert_not_called()

    def test_monthly_only_uses_current_month_without_receipts_or_annual_query(self):
        with patch.object(probe, "check_monthly", return_value={"monthly_cages": {}}) as monthly:
            result = probe.run_scenarios(self.client, {}, ["monthly", "monthly"])
        monthly.assert_called_once_with(self.client)
        self.assertEqual(result["scenarios"], ["core", "monthly"])
        self.assertEqual(self.periods, [probe.MONTH] * 5)
        self.assertNotIn(probe.REPORT, [c.args[0] for c in self.client.api.call_args_list])
        self.assertNotIn("unique_codes", result)
        self.assertNotIn("reports", result)

    def test_annual_and_monthly_share_one_fixture_without_receipts(self):
        with (
            patch.object(probe, "check_reports", return_value={}) as reports,
            patch.object(probe, "check_monthly", return_value={}) as monthly,
        ):
            result = probe.run_scenarios(self.client, {}, ["reports", "monthly"])
        reports.assert_called_once_with(self.client, with_receipts=False)
        monthly.assert_called_once_with(self.client)
        self.assertEqual(result["scenarios"], ["core", "monthly", "reports"])
        self.assertEqual(result["quantity_sheet_uploads"], 10)
        self.assertEqual(self.periods.count(probe.MONTH), 5)
        self.client.reject.assert_called_with(probe.EXPORT, {"period": probe.MONTH, "version": "empty"}, 409)

    def test_receipts_only_creates_one_room_and_no_quantity_sheets(self):
        with patch.object(probe, "check_receipts", return_value={"unique_codes": 36}) as receipts:
            result = probe.run_scenarios(self.client, {}, ["receipts"])
        receipts.assert_called_once_with(self.client)
        self.assertEqual(result["unique_codes"], 36)
        self.assertEqual([c.args[0] for c in self.client.api.call_args_list].count("/api/rooms"), 1)
        self.client.upload.assert_not_called()

    def test_combined_report_keeps_receipt_linkage_and_propagates_failures(self):
        with (
            patch.object(probe, "check_receipts", return_value={}) as receipts,
            patch.object(probe, "check_reports", side_effect=AssertionError("delivery mismatch")) as reports,
            self.assertRaisesRegex(AssertionError, "delivery mismatch"),
        ):
            probe.run_scenarios(self.client, {}, ["receipts", "reports"])
        receipts.assert_called_once_with(self.client)
        reports.assert_called_once_with(self.client, with_receipts=True)

    def test_invalid_selection_fails_before_contacting_server(self):
        with self.assertRaisesRegex(AssertionError, "Unknown"):
            probe.run_scenarios(self.client, {}, ["unexpected"])
        self.assertEqual(self.client.mock_calls, [])
