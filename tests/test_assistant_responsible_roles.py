"""Typed assistant answers keep the two registered responsible roles distinct."""

import json
import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.animal_question import explicit_person_role, recognize_headcount
from server_app.domains.assistant_query.answers import business_answer
from server_app.domains.assistant_query.intent import Clarification, Scope, follow_up, planned_scope, read_context
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.infrastructure import insert_room_record

TODAY = date(2026, 12, 8)
ADMIN = {"id": "admin", "role": "admin", "active": True}
NAME = "林示例"
PI = "宋示例、周示例"
ANIMALS = Scope("current_animals", NAME, source="cage_map")
FEE = Scope("feeding_fee", NAME, months=("2026-11",))


class AssistantResponsibleRolesTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / "assistant.sqlite"
        self.conn = sqlite3.connect(self.db)
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(self.conn)
        self.conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ADMIN["id"],))
        insert_room_record(
            self.conn,
            {
                "id": "mouse-room",
                "name": "实验间一",
                "defaultBillingItem": "mouse_standard",
                "billingProfileConfigured": True,
                "billingProfileConfirmed": True,
            },
        )

    def cage(self, key, count, *, pi=PI, owner=NAME, project="Z1001", status="active"):
        self.conn.execute(
            "INSERT INTO occupancies(id,slot_id,status,iacuc,pi,owner,payload) VALUES (?,?,?,?,?,?,?)",
            (key, key, status, project, pi, owner, json.dumps({"animalCount": count})),
        )

    def sheet(self, key, project, owner, count, *, pi=PI, opening_cages=20):
        self.conn.execute(
            """INSERT INTO quantity_sheets(id,month,pi,owner,iacuc,room_id,room_name,updated_at,payload)
               VALUES (?, '2026-11', ?, ?, ?, 'mouse-room', '实验间一', 'v1', ?)""",
            (
                key,
                pi,
                owner,
                project,
                json.dumps(
                    {
                        "id": key,
                        "month": "2026-11",
                        "iacuc": project,
                        "pi": pi,
                        "roomId": "mouse-room",
                        "initialCageCount": opening_cages,
                        "rows": [{"id": "row", "date": "2026-11-30", "animalCount": count}],
                    }
                ),
            ),
        )

    def answer(self, scope, *, progress=None):
        self.conn.commit()
        before = self.db.read_bytes()
        result = business_answer(ADMIN, scope, TODAY, database_path=self.db, progress=progress)
        self.assertEqual(self.db.read_bytes(), before)
        return result

    def test_local_headcount_uses_explicit_experimenter_and_keeps_raw_pi_group(self):
        self.cage("owned", 6, owner="章示例、林示例")
        self.cage("pi-only", 80, pi=NAME, owner="章示例")
        self.cage("similar-owner", 20, owner="林示例甲")
        self.cage("reserved", 22, status="reserved")
        self.conn.commit()
        question = f"按笼位图，实验负责人{NAME}目前养了多少只动物？"
        self.assertEqual(recognize_headcount(question), (NAME, None, "cage_map"))
        self.assertEqual(explicit_person_role(f"{NAME}作为实验负责人有多少只兔子？"), "owner")
        with patch.object(conversation, "_plan") as planner:
            result = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
        planner.assert_not_called()
        self.assertEqual(result["context"]["personRole"], "owner")
        self.assertEqual(result["summary"]["personRole"], "owner")
        self.assertEqual(
            result["summary"]["groups"], [{"pi": PI, "recordedAnimals": 6, "activeCages": 1, "missingCages": 0}]
        )

    def test_unqualified_name_clarifies_both_roles_before_showing_numbers(self):
        self.cage("owner", 6)
        self.cage("pi", 13, pi=NAME, owner="章示例")
        self.conn.commit()
        with patch.object(conversation, "_plan") as planner:
            first = conversation.ask(ADMIN, {"question": f"{NAME}目前养了几只？"}, database_path=self.db)
            result = conversation.ask(
                ADMIN,
                {"question": "按笼位图", "context": first["context"], "action": {"source": "cage_map"}},
                database_path=self.db,
            )
        planner.assert_not_called()
        self.assertNotIn("summary", result)
        self.assertEqual(result["clarification"]["title"], "按哪个负责人角色查询？")
        self.assertEqual([item["action"]["personRole"] for item in result["followUps"]], ["pi", "owner"])
        context = read_context(result["context"], TODAY)
        observed = {}
        for item in result["followUps"]:
            action = item["action"]
            narrowed = self.answer(follow_up(context, action))
            observed[action["personRole"]] = narrowed["summary"]["groups"][0]["recordedAnimals"]
            self.assertEqual(narrowed["context"]["personRole"], action["personRole"])
        self.assertEqual(observed, {"pi": 13, "owner": 6})

    def test_named_group_uses_the_pi_field_even_if_both_roles_match(self):
        self.cage("owner", 6)
        self.cage("pi", 13, pi=NAME, owner="章示例")
        self.conn.commit()
        question = f"按笼位图，{NAME}组目前养了多少只动物？"
        with patch.object(conversation, "_plan") as planner:
            result = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
        planner.assert_not_called()
        self.assertEqual(result["summary"]["personRole"], "pi")
        self.assertEqual(result["summary"]["groups"][0]["recordedAnimals"], 13)
        self.assertEqual(explicit_person_role(f"实验负责人{NAME}组目前养了多少只动物？", NAME), "owner")

    def test_only_verifiable_source_includes_zero_and_honors_an_explicit_empty_source(self):
        self.cage("missing", None, pi=NAME)
        self.sheet("zero", "Z1001", "示例实验员", 0, pi=NAME)
        scope = Scope("current_animals", NAME, person_role="pi")
        selected = self.answer(scope)
        self.assertEqual(selected["context"]["source"], "quantity_sheets")
        self.assertEqual(selected["summary"]["groups"][0]["recordedAnimals"], 0)
        self.assertEqual(selected["summary"]["target"], {"view": "billing-quantity-saved", "sheetId": "zero"})
        explicit = self.answer(follow_up(scope, {"source": "cage_map"}))
        self.assertEqual(explicit["summary"]["source"], "cage_map")
        self.assertIsNone(explicit["summary"]["groups"][0]["recordedAnimals"])

    @patch.object(conversation, "business_today", lambda: TODAY)
    def test_cage_question_selects_occupied_slots_even_when_only_the_ledger_has_headcounts(self):
        self.cage("in-use", None, pi=NAME)
        self.cage("reserved", 40, pi=NAME, status="reserved")
        self.sheet("ledger", "Z1001", "示例实验员", 12, pi=NAME, opening_cages=0)
        self.conn.commit()
        with patch.object(conversation, "_plan") as planner:
            cages = conversation.ask(ADMIN, {"question": f"{NAME}组占用了几个笼位？"}, database_path=self.db)
            animals = conversation.ask(ADMIN, {"question": f"{NAME}组养了多少只动物？"}, database_path=self.db)
        planner.assert_not_called()
        self.assertEqual((cages["context"]["source"], cages["summary"]["countMetric"]), ("cage_map", "cages"))
        self.assertEqual(cages["summary"]["groups"][0]["activeCages"], 1)
        self.assertEqual(animals["context"]["source"], "quantity_sheets")
        self.assertEqual(animals["summary"]["groups"][0]["recordedAnimals"], 12)

    @patch.object(conversation, "business_today", lambda: TODAY)
    def test_two_cage_sources_show_verified_values_and_preserve_chosen_source_when_switching_units(self):
        self.cage("in-use", None, pi=NAME)
        self.sheet("ledger", "Z1001", "示例实验员", 0, pi=NAME)
        self.conn.commit()
        with patch.object(conversation, "_plan") as planner:
            choice = conversation.ask(ADMIN, {"question": f"{NAME}组养了多少笼？"}, database_path=self.db)
            self.assertNotIn("clarification", choice)
            self.assertIn("1 笼", choice["answer"])
            self.assertIn("20 笼", choice["answer"])
            self.assertIn("2026-11", choice["answer"])
            self.assertNotIn("source", choice["context"])
            self.assertEqual([i["resultIndexes"] for i in choice["evidence"]["items"]], [[0], [1]])
            self.assertEqual([r["dataset"] for r in choice["results"]], ["occupancies", "quantity_sheets"])
            self.assertIn("reference", choice["results"][1])
            ledger = conversation.ask(
                ADMIN, {"question": "按数量统计表", "context": choice["context"]}, database_path=self.db
            )
            self.assertEqual(ledger["summary"]["groups"][0]["recordedCages"], 20)
            self.assertIn("已登记 20 笼", ledger["answer"])
            animals = conversation.ask(
                ADMIN, {"question": "那只数呢？", "context": ledger["context"]}, database_path=self.db
            )
            self.assertEqual(animals["context"], {**ledger["context"], "countMetric": "animals"})
            self.assertEqual(animals["summary"]["groups"][0]["recordedAnimals"], 0)
        planner.assert_not_called()

    @patch.object(conversation, "business_today", lambda: TODAY)
    def test_payment_question_controls_the_fee_card_even_when_planner_names_another_metric(self):
        self.sheet("one", "Z1001", NAME, 8)
        self.conn.commit()
        plan = {"intent": {"kind": "feeding_fee", "person": NAME, "personRole": "owner", "feeMetric": "grossAmount"}}
        with patch.object(conversation, "_plan", return_value=plan):
            for phrase, metric in (
                ("扣除单位支持后还要交多少", "payableAmount"),
                ("实际付多少", "payableAmount"),
                ("支持额是多少", "supportAmount"),
            ):
                reply = conversation.ask(
                    ADMIN, {"question": f"实验负责人{NAME}上个月的饲养费{phrase}？"}, database_path=self.db
                )
                self.assertEqual(reply["summary"]["feeMetric"], metric)
                self.assertEqual(reply["context"]["feeMetric"], metric)
            paid = conversation.ask(
                ADMIN, {"question": f"实验负责人{NAME}上个月的饲养费实际付了多少？"}, database_path=self.db
            )
            self.assertIn("付款", paid["clarification"]["title"])
            self.assertNotIn("summary", paid)

    def test_two_sources_do_not_merge_people_who_match_different_roles(self):
        self.cage("mapped", 4, pi=NAME, owner="其他实验员")
        self.sheet("ledger", "Z1001", NAME, 8)
        result = self.answer(Scope("current_animals", NAME))
        self.assertIn("负责人角色", result["clarification"]["title"])
        self.assertEqual(result["results"], [])

    @patch.object(conversation, "business_today", lambda: TODAY)
    def test_spoken_request_checks_both_sources_even_when_one_source_is_empty_or_incomplete(self):
        self.cage("present", 4, pi=NAME)
        self.cage("missing", None, pi=NAME)
        self.cage("unrelated", 41, pi="别人")
        self.conn.commit()
        with patch.object(conversation, "_plan", side_effect=AssertionError("unexpected model call")):
            result = conversation.ask(
                ADMIN,
                {"question": f"麻烦看看{NAME}组手头养多少只，图上和表上各是多少？漏填的也说明一下。"},
                database_path=self.db,
            )
            self.assertEqual(result["context"]["person"], NAME)
            self.assertNotIn("41", result["answer"])
            self.assertIn("已核实 4 只", result["answer"])
            self.assertIn("1 个在用笼位未登记只数", result["answer"])
            self.assertIn("没有匹配的登记表", result["answer"])
            self.assertEqual(result["evidence"]["completeness"], "partial")
            self.sheet("zero", "Z1001", "甲示例", 0, pi=NAME)
            self.conn.commit()
            both = conversation.ask(
                ADMIN, {"question": f"{NAME}组的在养笼数和只数，两种口径分别多少？"}, database_path=self.db
            )
            for expected in ("已核实 4 只", "2 笼", "0 只", "20 笼", "2026-11-30"):
                self.assertIn(expected, both["answer"])
            self.assertEqual(both["evidence"]["completeness"], "partial")
            other = conversation.ask(ADMIN, {"question": f"{NAME}组的笼图和月表，数字一致吗？"}, database_path=self.db)
            self.assertEqual([part["dataset"] for part in other["results"]], ["occupancies", "quantity_sheets"])
            self.assertIn("只数差额待核实", other["answer"])

    def test_unique_verified_owner_project_is_named_and_ambiguous_links_still_ask(self):
        self.sheet("one", "Z1001", NAME, 8)
        single = self.answer(FEE)
        self.assertEqual(single["context"]["iacuc"], "Z1001")
        self.assertIn("IACUC Z1001", single["answer"])
        self.assertIn("应缴", single["answer"])
        self.sheet("two", "Z1002", NAME, 5)
        several = self.answer(FEE)
        self.assertIn("IACUC", several["clarification"]["title"])
        self.assertCountEqual([a["action"]["iacuc"] for a in several["followUps"]], ["Z1001", "Z1002"])

    def test_legacy_keeps_its_source_choice_and_a_sole_project_prompt(self):
        self.cage("here", 4)
        self.sheet("one", "Z1001", NAME, 8)
        self.conn.commit()
        animals = business_answer(
            ADMIN, Scope("current_animals", NAME, person_role="owner"), TODAY, database_path=self.db, smart=False
        )
        self.assertIn("按哪个来源", animals["clarification"]["title"])
        fee = business_answer(ADMIN, FEE, TODAY, database_path=self.db, smart=False)
        self.assertIn("IACUC", fee["clarification"]["title"])

    def test_named_room_source_and_unit_followups_stay_in_the_original_room(self):
        self.conn.execute("UPDATE rooms SET name='9042' WHERE id='mouse-room'")
        insert_room_record(self.conn, {"id": "other-room", "name": "9043"})
        self.cage("here", 4, pi=NAME)
        self.cage("there", 41, pi=PI)
        self.cage("missing", None, pi=PI)
        self.conn.execute("UPDATE occupancies SET room_id=CASE WHEN id='there' THEN 'other-room' ELSE 'mouse-room' END")
        self.sheet("ledger", "Z1001", NAME, 8)
        self.conn.commit()
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("unexpected model call")),
        ):
            first = conversation.ask(ADMIN, {"question": "9042现在养了多少只？"}, database_path=self.db)
            self.assertEqual(first["context"]["roomId"], "mouse-room")
            self.assertIn("4 只", first["answer"])
            self.assertIn("8 只", first["answer"])
            self.assertNotIn("41", first["answer"])
            self.assertEqual(first["evidence"]["completeness"], "partial")
            for question, source in (("表上呢？", "quantity_sheets"), ("只看笼位图", "cage_map")):
                reply = conversation.ask(
                    ADMIN, {"question": question, "context": first["context"]}, database_path=self.db
                )
                self.assertEqual(reply["context"]["source"], source)
                self.assertEqual(reply["context"]["roomId"], "mouse-room")
                self.assertNotIn("41", reply["answer"])
            conflicting = conversation.ask(
                ADMIN,
                {"question": "只看笼位图", "roomId": "other-room", "context": first["context"]},
                database_path=self.db,
            )
            self.assertIn("饲养间", conflicting["clarification"]["title"])

    @patch.object(conversation, "business_today", lambda: TODAY)
    def test_model_can_change_the_count_metric_without_losing_a_historical_scope(self):
        self.sheet("mouse", "Z1001", NAME, 7)
        self.conn.commit()
        with patch.object(
            conversation,
            "_plan",
            side_effect=[
                {"intent": {"kind": "current_animals", "person": NAME, "species": "mouse", "countMetric": "cages"}},
                {"followUp": {"countMetric": "animals"}},
            ],
        ) as planner:
            cages = conversation.ask(
                ADMIN, {"question": f"11月30日实验负责人{NAME}的小鼠用了几个饲养笼？"}, database_path=self.db
            )
            animals = conversation.ask(
                ADMIN,
                {"question": "换成动物个体来算呢？", "context": cages["context"], "dialogue": cages["dialogue"]},
                database_path=self.db,
            )
        self.assertEqual(planner.call_count, 2)
        self.assertEqual(cages["context"]["countMetric"], "cages")
        self.assertEqual(cages["context"]["ledgerPeriod"], "2026-11-30")
        self.assertEqual(cages["summary"]["groups"][0]["recordedCages"], 20)
        self.assertEqual(animals["context"], {**cages["context"], "countMetric": "animals"})
        self.assertEqual(animals["summary"]["groups"][0]["recordedAnimals"], 7)

    def test_inferred_role_survives_source_change_and_ledger_preserves_separate_business_scopes(self):
        self.cage("owner", 6)
        self.sheet("owner", "Z1001", NAME, 8)
        self.sheet("duplicate", "Z1001", "章示例", 8)
        self.sheet("other-project", "Z1002", NAME, 4)
        self.sheet("pi-only", "Z1003", "章示例", 50, pi=NAME)
        progress = Mock()
        result = self.answer(ANIMALS, progress=progress)
        self.assertEqual(result["context"]["personRole"], "owner")
        self.assertEqual(
            [item.args[0] for item in progress.call_args_list], ["resolve_person", "read_cage_map", "summarize"]
        )
        ledger = self.answer(follow_up(read_context(result["context"], TODAY), {"source": "quantity_sheets"}))
        self.assertEqual(ledger["summary"]["personRole"], "owner")
        self.assertEqual(ledger["summary"]["groups"][0]["recordedAnimals"], 4)
        self.assertEqual(ledger["summary"]["groups"][0]["missingCount"], 1)

    def test_explicit_role_wins_over_model_and_unqualified_text_has_no_assumed_role(self):
        plan = {"kind": "feeding_fee", "person": NAME, "personRole": "pi"}
        self.assertEqual(planned_scope(plan, f"实验负责人{NAME}上月饲养费？", [], TODAY).person_role, "owner")
        self.assertIsNone(planned_scope(plan, f"{NAME}上月饲养费？", [], TODAY).person_role)
        self.assertIsNone(explicit_person_role(f"{NAME}上月的 IACUC PI-001 饲养费？", NAME))
        with self.assertRaisesRegex(Clarification, "项目负责人还是实验负责人"):
            planned_scope(plan, f"{NAME}按项目负责人或实验负责人查上月饲养费？", [], TODAY)

    def test_fee_role_ambiguity_requires_an_explicit_choice(self):
        self.sheet("pi-fees", "Z1002", "章示例", 8, pi=NAME)
        self.sheet("owner-fees", "Z1001", NAME, 6)
        result = self.answer(FEE)
        self.assertNotIn("summary", result)
        self.assertEqual([item["action"]["personRole"] for item in result["followUps"]], ["pi", "owner"])
        pi = self.answer(follow_up(read_context(result["context"], TODAY), {"personRole": "pi"}))
        self.assertEqual([row["pi"] for row in pi["summary"]["groups"]], [NAME])

    def test_owner_fee_checks_exact_associated_project_and_uses_frozen_project_allocation(self):
        self.sheet("owned-project", "Z1001", NAME, 6)
        self.sheet("other-project", "Z1002", "章示例", 8)
        self.conn.execute(
            """INSERT INTO billing_workflows
               (id,business_key,iacuc,month,source_type,workflow_status,current_version_id,payload)
               VALUES ('workflow','business','pi','2026-11','pi_merged_quantity_sheet','statement_locked','version',?)""",
            (json.dumps({"pi": PI, "owner": f"{NAME}、章示例", "iacucs": ["Z1001", "Z1002"]}),),
        )
        self.conn.execute(
            """INSERT INTO billing_statement_versions
               (id,workflow_id,version_no,version_status,workflow_status,generated_at,payload)
               VALUES ('version','workflow',1,'active','statement_locked','2026-12-01',?)""",
            (json.dumps({"id": "version", "statement": {"totalAmount": 60, "iacucs": ["Z1001", "Z1002"]}}),),
        )
        self.conn.execute(
            "INSERT INTO billing_statement_version_lines(id,version_id,line_date,payload) VALUES ('line','version','2026-11-01',?)",
            (
                json.dumps(
                    {
                        "amount": 60,
                        "cumulative": 60,
                        "iacucBreakdown": [
                            {"iacuc": "Z1001", "amount": 14, "supportAmount": 4, "payableAmount": 10},
                            {"iacuc": "Z1002", "amount": 50, "supportAmount": 0, "payableAmount": 50},
                        ],
                    }
                ),
            ),
        )
        reply = self.answer(FEE)
        self.assertEqual(reply["context"]["personRole"], "owner")
        self.assertNotIn("summary", reply)
        self.assertEqual(reply["followUps"], [{"label": "只查 Z1001", "action": {"iacuc": "Z1001"}}])
        scope = read_context(reply["context"], TODAY)
        invalid = self.answer(follow_up(scope, {"iacuc": "Z1002"}))
        self.assertNotIn("summary", invalid)
        self.assertIn("关联记录", invalid["clarification"]["description"])
        selected = self.answer(follow_up(scope, {"iacuc": "Z1001"}))
        summary = selected["summary"]
        self.assertEqual(summary["personRole"], "owner")
        self.assertEqual(summary["iacuc"], "Z1001")
        self.assertIn("关联项目", summary["notes"][0])
        (group,) = summary["groups"]
        self.assertEqual(group["pi"], PI)
        self.assertEqual(group["rows"][0]["source"], "frozen")
        self.assertEqual(group["amounts"]["payableAmount"]["completeTotal"], 10)

        self.conn.execute("UPDATE billing_statement_versions SET payload = 'invalid JSON' WHERE id = 'version'")
        damaged = self.answer(follow_up(scope, {"iacuc": "Z1001"}))["summary"]["groups"][0]
        self.assertEqual(damaged["rows"][0]["status"], "error")
        self.assertIsNone(damaged["amounts"]["payableAmount"]["completeTotal"])
