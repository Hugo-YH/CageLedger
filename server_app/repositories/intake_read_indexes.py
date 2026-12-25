"""Narrow, transaction-visible intake projections for menus, arrivals and reception dates."""

from .read_indexes import index_hint

MENU_INDEX = "idx_intake_filter_summary"
RECEIVED_INDEX = "idx_intake_received_summary"
_MENU = "'$.confirmedCardCount','$.intakePurpose'"
_RECEIVED = "'$.receipts','$.species','$.intakePurpose'"


def _fields(paths, column="payload"):
    # Missing fields stay JSON null. Malformed legacy records never block
    # creation of the index and retain the original query's read-time error.
    return f"CASE WHEN json_valid({column}) THEN json_extract({column},{paths}) END"


def _read(paths, column):
    return f"coalesce({_fields(paths, column)},json_extract({column},{paths}))"


def menu_expression(column):
    if column == "intakePurpose":
        return f"coalesce(json_extract({_read(_MENU, 'payload')},'$[1]'),'housing')"
    return f"coalesce(json_extract({_read(_MENU, 'payload')},'$[0]'),0) || ' / ' || coalesce(card_count,0) || ' 张'"


def received_source(conn):
    hint = index_hint(conn, RECEIVED_INDEX)
    return f"intake_batches b{hint}", _read(_RECEIVED, "b.payload")


INTAKE_READ_INDEXES = (
    f"""CREATE INDEX IF NOT EXISTS {MENU_INDEX}
        ON intake_batches(status,intake_date,id,card_count,{_fields(_MENU)},supplier,quantity,room_name,pi,owner,iacuc)""",
    f"""CREATE INDEX IF NOT EXISTS {RECEIVED_INDEX}
        ON intake_batches(id,intake_date,iacuc,batch_no,pi,quantity,room_name,updated_at,{_fields(_RECEIVED)})
        WHERE status='received'""",
)
