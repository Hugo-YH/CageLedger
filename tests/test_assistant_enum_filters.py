import sqlite3
import unittest
from contextlib import closing

from server_app.domains.assistant_query.answer_shape import normalize_answer_queries
from server_app.domains.assistant_query.enum_filters import metadata
from server_app.domains.assistant_query.model import QueryError
from server_app.domains.assistant_query.query import Query
from server_app.domains.assistant_query.query_evidence import query_outcome


def count(dataset, field, op, value, *, extra=None):
    return {
        "dataset": dataset,
        "filters": [{"field": field, "op": op, "value": value}, *(extra or [])],
        "metrics": [{"op": "count", "as": "rows"}],
    }


class EnumFilterTests(unittest.TestCase):
    def test_module_counts_include_legacy_keys_and_local_titles_of_all_registered_statuses(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            db.execute("CREATE TABLE feedback(id, number, title, kind, module, status, created_at, updated_at)")
            db.executemany(
                "INSERT INTO feedback(id,kind,module,status) VALUES(?,?,?,?)",
                [
                    ("example-a", "suggestion", "quarantine", "closed"),
                    ("example-b", "suggestion", "检疫管理", "pending"),
                    ("example-c", "suggestion", "unrelated", "pending"),
                    ("example-d", "question", "检疫管理", "pending"),
                    ("example-e", "suggestion", "quarantine", "deleted"),
                ],
            )
            q = count(
                "feedback",
                "module",
                "eq",
                "检疫",
                extra=[
                    {"field": "kind", "op": "eq", "value": "功能建议"},
                    {"field": "status", "op": "eq", "value": "待处理"},
                ],
            )
            question = "检疫模块登记了几条功能建议反馈？"
            (plan,) = normalize_answer_queries(question, [q])
            result = Query(plan).execute(db, lambda: None, {})
            self.assertEqual(result["rows"], [{"rows": 2}])
            _, evidence, report = query_outcome([plan], [result], question=question)
            self.assertIn("相关模块 检疫管理", evidence["scopeLabels"])
            self.assertIn("反馈类别 功能建议", evidence["scopeLabels"])
            self.assertNotIn("检疫管理", str(report))
            self.assertEqual(q["filters"][-1]["value"], "待处理")

    def test_explicit_and_inherited_status_remain_and_module_text_is_open(self):
        q = count(
            "feedback",
            "module",
            "eq",
            "自定义冷藏系统",
            extra=[{"field": "status", "op": "in", "value": ["已关闭", "待处理"]}],
        )
        for question, inherited in (("登记的反馈有多少还待处理或已关闭？", False), ("登记的反馈还有几条？", True)):
            (plan,) = normalize_answer_queries(question, [q], inherited=inherited)
            self.assertEqual(plan["filters"][0], q["filters"][0])
            self.assertEqual(plan["filters"][1]["value"], ["closed", "pending"])
        q = count("feedback", "title", "eq", "故障")
        self.assertEqual(normalize_answer_queries("反馈标题为故障的有几条", [q])[0]["filters"], q["filters"])

    def test_unconsumed_status_expressions_are_never_removed(self):
        q = count("feedback", "status", "eq", "pending")
        for question in (
            "登记了几条既没办完也没关的反馈？",
            "登记了几条状态是 PENDING 的反馈？",
            "登记了几条标着“旧流程-X”的反馈？",
            "只看还要我跟进的，登记了几条反馈？",
            "不算已走完的，登记了几条反馈？",
            "上面的反馈里登记了几条？",
        ):
            with self.subTest(question=question):
                (plan,) = normalize_answer_queries(question, [q])
                self.assertEqual(plan["filters"], q["filters"])
        for question in ("站内反馈上周登记了几条？", "帮我统计检疫管理模块一共录入了多少条功能建议反馈？"):
            with self.subTest(question=question):
                (plan,) = normalize_answer_queries(question, [q])
                self.assertEqual(plan["filters"], [])

    def test_related_closed_options_are_grounded_and_unknown_values_never_execute(self):
        q = {
            "dataset": "inspections",
            "select": ["id"],
            "whereRelated": [
                {
                    "relation": "findings",
                    "filters": [
                        {"field": "module", "op": "eq", "value": "进阶评估"},
                        {"field": "status", "op": "contains", "value": "已关闭"},
                    ],
                }
            ],
        }
        (plan,) = normalize_answer_queries("查看进阶评估下已关闭的异常", [q])
        self.assertEqual([f["value"] for f in plan["whereRelated"][0]["filters"]], ["advancedAssessment", "resolved"])
        self.assertEqual(metadata("data_quality_issues", "status")["enumValues"]["retained_history"], "保留历史")
        with self.assertRaisesRegex(QueryError, "可选值"):
            normalize_answer_queries("只查此反馈类别", [count("feedback", "kind", "in", ["故障", "未知类型"])])
        archive = count("data_quality_issues", "code", "eq", "legacyAbC")
        self.assertEqual(normalize_answer_queries("", [archive])[0]["filters"], archive["filters"])
        free = count("inspection_findings", "id", "eq", "已关闭")
        self.assertEqual(normalize_answer_queries("", [free])[0]["filters"], free["filters"])
