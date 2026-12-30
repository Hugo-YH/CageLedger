"""Selection for additive runtime event fields, including uncertain data flow."""

import sys
import unittest
from pathlib import Path

from tests import test_verification_impact as fixtures

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import verification_impact as impact
from verification_dependencies import Consumers, backend_edges
from verification_logging import CACHE, LOGGING, added_fields, field_consumers

BEFORE = """_FIELDS = frozenset({"status"})
def _safe_fields(fields):
    return {k: v for k, v in fields.items() if k in _FIELDS}
def emit_event(name, **fields):
    return _safe_fields(fields)
"""
AFTER = BEFORE.replace('"status"', '"status", "threadCpuMs"')
CONTRACT = "tests/test_runtime_logging.py"
FEEDBACK = "server_app/domains/feedback/worker.py"
REPORT = "server_app/domains/husbandry/monthly_cages.py"
IMPORT = "from server_app.runtime_logging import emit_event as record\n"
PERF = (
    IMPORT
    + """def log_perf(label, started_at, **fields):
    record("perf", **fields)
"""
)


class LoggingSelectionTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.ImpactTests()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.repo, self.write = fixture.repo, fixture.write
        self.write(LOGGING, BEFORE)
        self.write(CONTRACT, "from server_app import runtime_logging")
        self.write(REPORT, IMPORT + "record('slow', threadCpuMs=1)")
        self.write(FEEDBACK, IMPORT + "def run():\n    fields = {'status': 1}\n    record('sync', **fields)")
        fixture.save()
        self.base = fixture.git("rev-parse", "HEAD")
        self.write(LOGGING, AFTER)

    def files(self):
        return {p.relative_to(self.repo).as_posix() for p in self.repo.rglob("*.py")}

    def callers(self):
        return field_consumers(self.repo, backend_edges(self.repo, self.files()), {"threadCpuMs"})[0]

    def test_only_added_fields_narrow_domains_with_direct_contract_coverage(self):
        plan = impact.release_plan(self.repo, self.base)
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(plan["areas"], ["husbandry"])
        self.assertIn(CONTRACT, plan["backend"])
        self.assertNotIn("tests/e2e/feedback-diagnostics.spec.ts", plan["browser"])
        trace = plan["dependencies"][LOGGING]
        self.assertEqual(trace["added_fields"], ["threadCpuMs"])
        self.assertEqual(trace["field_callers"], [REPORT])
        (self.repo / CONTRACT).unlink()
        self.write("tests/test_incidental.py", "from server_app.runtime_logging import log_context")
        trace = Consumers(self.repo, self.base, self.files()).resolve(LOGGING, "backend", impact.areas_for)
        self.assertEqual(trace["symbols"], ["*"])
        self.assertIn(FEEDBACK, trace["consumers"])

    def test_filter_edits_removals_internal_events_and_exposed_sets_do_not_narrow(self):
        self.assertIsNone(added_fields(AFTER, BEFORE))
        self.assertIsNone(added_fields(BEFORE, AFTER.replace('"status", ', "")))
        self.assertIsNone(added_fields(BEFORE, AFTER.replace("if k in", "if k and k in")))
        for tail in (
            "alias = _FIELDS",
            "alias = globals()['_FIELDS']",
            "emit_event('event', threadCpuMs=1)",
            "_FIELDS |= other",
        ):
            with self.subTest(tail=tail):
                self.assertIsNone(added_fields(BEFORE + tail, AFTER + tail))

    def test_unknown_fields_reads_writes_and_conditional_assignments_are_kept(self):
        bodies = [
            "fields['threadCpuMs'] = 1",
            "fields.update(extra)",
            "import fields.extra",
            "fields |= extra",
            "send(fields)",
            "other = fields",
            "fields = {**extra}",
            "def nested(): return fields",
            "if enabled: fields = {}",
            "global fields",
        ]
        for body in bodies:
            with self.subTest(body=body):
                self.write(
                    FEEDBACK, IMPORT + f"def run():\n    fields = {{}}\n    {body}\n    record('sync', **fields)"
                )
                self.assertIn(FEEDBACK, self.callers())
        for body in (
            "def run(fields):\n    if enabled: fields = {}\n    record('sync', **fields)",
            "def run():\n    def nested(): fields = {}\n    record('sync', **fields)",
            "record('sync', **(usage() if slow else {}))",
            "record('sync', **{'threadCpuMs': 1})",
            "alias = record",
            "record('sync')\ndef run():\n    from server_app.runtime_logging import emit_event as other\n    other('slow', **kw)",
        ):
            with self.subTest(body=body):
                self.write(FEEDBACK, IMPORT + body)
                self.assertIn(FEEDBACK, self.callers())

    def test_alias_module_star_and_transitive_reexports_are_kept(self):
        self.write(FEEDBACK, IMPORT + "record('sync', status=1)")
        bridge = "server_app/shared/bridge.py"
        for source in (
            "from server_app.domains.feedback.worker import record as send",
            "from server_app.domains.feedback import worker as w\nw.record('slow', threadCpuMs=1)",
            "from server_app.domains.feedback import worker as w\nforward(w)",
            "from server_app.domains.feedback import worker as w\nw.__dict__['record']('slow', threadCpuMs=1)",
            "from server_app.domains.feedback.worker import *",
        ):
            with self.subTest(source=source):
                self.write(bridge, source)
                self.write("server_app/last.py", "from server_app.shared.bridge import record as send")
                self.assertIn(FEEDBACK, self.callers())
        self.write(bridge, "from server_app.domains.feedback import worker as w\nw.run()")
        self.write("server_app/last.py", "from server_app.shared import bridge\nbridge.w.record('slow', threadCpuMs=1)")
        self.assertIn(FEEDBACK, self.callers())
        self.write(bridge, "def f():\n    from server_app.domains.feedback import worker as w\n    w.run()")
        self.write("server_app/last.py", "from server_app.shared import bridge\nregister(bridge)")
        self.assertNotIn(FEEDBACK, self.callers())
        self.write(
            bridge, "def f():\n    global w\n    from server_app.domains.feedback import worker as w\n    w.run()"
        )
        self.assertIn(FEEDBACK, self.callers())
        self.write("tests/helpers.py", IMPORT)
        self.assertIn("tests/helpers.py", self.callers())

    def test_only_transparent_log_perf_forwarding_can_skip_unrelated_cache_readers(self):
        self.write(CACHE, PERF)
        call = "from server_app.cache import log_perf as perf\nperf('stage', 0, "
        self.write(FEEDBACK, call + "rows=1)")
        self.assertNotIn(CACHE, self.callers())
        for fields in ("threadCpuMs=1", "**unknown"):
            self.write(FEEDBACK, call + fields + ")")
            self.assertIn(CACHE, self.callers())
        self.write(FEEDBACK, call + "rows=1)")
        self.write(CACHE, PERF.replace('record("perf"', 'fields.update(extra)\n    record("perf"'))
        self.assertIn(CACHE, self.callers())
        self.write(CACHE, PERF.replace('record("perf"', 'import other as fields\n    record("perf"'))
        self.assertIn(CACHE, self.callers())

    def test_selector_itself_gets_verification_regressions(self):
        self.write(LOGGING, BEFORE)
        self.write("scripts/verification_logging.py", "value = 1")
        plan = impact.release_plan(self.repo, self.base)
        self.assertIn("verification", plan["areas"])
        self.assertIn("tests/test_verification_workflow.py", plan["backend"])
