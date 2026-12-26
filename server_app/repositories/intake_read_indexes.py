"""Narrow, transaction-visible intake projections for menus, arrivals and reception dates."""

from .read_indexes import index_hint

MENU_INDEX = "idx_intake_filter_summary"
RECEIVED_INDEX = "idx_intake_received_summary"
OPEN_DELIVERY_INDEX = "idx_intake_open_deliveries"
# Only the small set of in-progress housing orders with physical receipts.
# CASE also protects index maintenance for legacy records with malformed JSON.
OPEN_DELIVERY = """status IN ('pending_print','printed') AND
    CASE WHEN json_valid(payload) THEN
        json_type(payload,'$.receivedQuantity')='integer' AND json_extract(payload,'$.receivedQuantity')>0
        AND coalesce(json_extract(payload,'$.intakePurpose'),'housing')<>'direct_sampling'
    ELSE 0 END"""
_MENU = "'$.confirmedCardCount','$.intakePurpose'"
_RECEIVED = "'$.receipts','$.species','$.intakePurpose'"


def _fields(paths, column="payload"):
    # Missing fields stay JSON null. Malformed legacy records never block
    # creation of the index and retain the original query's read-time error.
    return f"CASE WHEN json_valid({column}) THEN json_extract({column},{paths}) END"


def _read(paths, column):
    return f"coalesce({_fields(paths, column)},json_extract({column},{paths}))"


def menu_counts(column, hint, where):
    # LIMIT -1 keeps SQLite from flattening the projection into the aggregate.
    # The sorter sees small indexed fields instead of a full payload per row.
    fields = _read(_MENU, "payload")
    source = f"FROM intake_batches{hint}{where} LIMIT -1"
    if column == "intakePurpose":
        return f"""WITH options AS (
            SELECT coalesce(json_extract({fields},'$[1]'),'housing') AS value {source}
        ) SELECT value,count(*) AS count FROM options"""
    # Many batches share the same projected counts. Format each combination
    # once, then merge identical labels (missing vs zero, different purposes).
    return f"""WITH options AS (
        SELECT {fields} AS fields, CAST(coalesce(card_count,0) AS TEXT) AS cards {source}
    ), counts AS (
        SELECT fields,cards,count(*) AS n FROM options GROUP BY fields,cards
    )
    SELECT coalesce(json_extract(fields,'$[0]'),0) || ' / ' || cards || ' 张' AS value,
           sum(n) AS count FROM counts"""


def open_delivery_source(conn):
    return f"intake_batches{index_hint(conn, OPEN_DELIVERY_INDEX)} WHERE {OPEN_DELIVERY}"


def received_source(conn):
    hint = index_hint(conn, RECEIVED_INDEX)
    return f"intake_batches b{hint}", _read(_RECEIVED, "b.payload")


INTAKE_READ_INDEXES = (
    f"""CREATE INDEX IF NOT EXISTS {MENU_INDEX}
        ON intake_batches(status,intake_date,id,card_count,{_fields(_MENU)},supplier,quantity,room_name,pi,owner,iacuc)""",
    f"""CREATE INDEX IF NOT EXISTS {RECEIVED_INDEX}
        ON intake_batches(id,intake_date,iacuc,batch_no,pi,quantity,room_name,updated_at,{_fields(_RECEIVED)})
        WHERE status='received'""",
    f"CREATE INDEX IF NOT EXISTS {OPEN_DELIVERY_INDEX} ON intake_batches(id) WHERE {OPEN_DELIVERY}",
)
