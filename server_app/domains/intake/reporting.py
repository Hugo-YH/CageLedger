"""Shared reservation fields for the reception Word export and batch statistics."""

import re
from collections import defaultdict

from server_app.config import IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH
from server_app.performance import measure_stage
from server_app.repositories.iacuc import read_principal_candidates


def known_text(value):
    value = re.sub(r"[\t\r\n]+", "", str(value or "")).strip()
    return "" if value == "-" else value


def iacuc_code(item):
    code = str(item.get("iacuc") or "").strip().upper()
    return "" if code == "-" else code


def principal(names, code):
    if not code:
        return {"pi": "", "issue": "IACUC 未填写"}
    if not names:
        return {"pi": "", "issue": "项目汇总表未找到该 IACUC"}
    if "" in names:
        return {"pi": "", "issue": "项目汇总表未填写项目负责人"}
    if len(names) != 1:
        return {"pi": "", "issue": "项目汇总表的项目负责人匹配不唯一"}
    return {"pi": next(iter(names))}


@measure_stage("intake_list.projects")
def project_batches(conn, batches):
    """Resolve exact matches from one index read within the caller's batch snapshot."""
    codes = {iacuc_code(batch) for batch in batches} - {""}
    principal_names = defaultdict(set)
    if codes:
        index = read_principal_candidates(conn, IACUC_INDEX_PATH, LEGACY_IACUC_INDEX_PATH, codes)
        for item in index["items"]:
            code = iacuc_code(item)
            if code in codes:
                principal_names[code].add(known_text(item.get("pi")))

    projected = []
    for batch in batches:
        code = iacuc_code(batch)
        reporting = {
            **principal(principal_names.get(code), code),
            "iacuc": code,
            "strain": known_text(batch.get("strainStandard")) or known_text(batch.get("strainRaw")),
        }
        projected.append({**batch, "reporting": reporting})
    return projected
