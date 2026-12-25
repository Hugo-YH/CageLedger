"""Request-local application selection, without publishing transaction-local data."""

from contextlib import closing

from server_app.domains.iacuc.rules import normalize_iacuc_number
from server_app.repositories.application_index import candidate_codes
from server_app.repositories.payload_projection import payloads_by_rowids


def applications_for_iacucs(conn, iacucs):
    wanted = {normalize_iacuc_number(value) for value in iacucs}
    wanted.discard("")
    if not wanted:
        return {}
    selected = {}
    with closing(candidate_codes(conn, wanted)) as candidates:
        for rowid, raw_code in candidates:
            code = normalize_iacuc_number(raw_code)
            if code in wanted:
                selected.setdefault(code, rowid)
                if len(selected) == len(wanted):
                    break
    rows = payloads_by_rowids(conn, "experiment_applications", list(selected.values()))
    return {normalize_iacuc_number(item.get("iacuc", "")): item for item in rows}
