"""Content revision shared by settlement previews and document exports."""

import hashlib
import json


def settlement_document_revision(statement, lines):
    # Live calculations assign transient IDs and a build timestamp on every read.
    header = {key: value for key, value in statement.items() if key not in ("id", "generatedAt")}
    details = [{key: value for key, value in line.items() if key not in ("id", "statementId")} for line in lines]
    return hashlib.sha256(json.dumps((header, details), sort_keys=True, ensure_ascii=False).encode()).hexdigest()
