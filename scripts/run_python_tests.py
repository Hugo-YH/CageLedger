"""Run explicit unittest targets and prove exact, nonempty, unskipped execution."""

import argparse
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def identifiers(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from identifiers(test)
        else:
            yield test.id()


class ExactResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.executed = []

    def startTest(self, test):
        self.executed.append(test.id())
        super().startTest(test)


def run_targets(targets):
    if not targets:
        raise ValueError("必须指定 Python 测试模块、类或方法。")
    suite = unittest.TestSuite()
    for target in targets:
        selected = unittest.defaultTestLoader.loadTestsFromNames([target])
        if not selected.countTestCases():
            raise ValueError(f"{target} 没有测试用例，不能通过。")
        suite.addTest(selected)
    planned = sorted(identifiers(suite))
    if len(set(planned)) != len(planned):
        raise ValueError("重复指定 Python 用例")
    result = unittest.TextTestRunner(verbosity=1, resultclass=ExactResult).run(suite)
    if sorted(result.executed) != planned or result.skipped or result.expectedFailures:
        raise ValueError("Python 用例漏跑、跳过或预期失败，不能通过。")
    if result.wasSuccessful():
        print("CAGELEDGER_UNIT " + json.dumps(planned))
    return result.wasSuccessful()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="+")
    try:
        raise SystemExit(0 if run_targets(parser.parse_args().targets) else 1)
    except ValueError as error:
        raise SystemExit(str(error)) from error
