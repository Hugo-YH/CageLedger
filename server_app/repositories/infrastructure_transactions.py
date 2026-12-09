"""Read dependencies for infrastructure commands under the caller's writer lock."""

import json


def _ids(values):
    return json.dumps(sorted({str(value) for value in values if value not in (None, "")}))


def _payloads(conn, table, values, order):
    if not values:
        return []
    return [
        json.loads(row[0])
        for row in conn.execute(
            f"SELECT payload FROM {table} WHERE id IN (SELECT value FROM json_each(?)) ORDER BY {order}",
            (_ids(values),),
        )
    ]


def read_infrastructure_context(conn, batches):
    """Keep the existing mutations/permission diff over their actual dependencies.

    Descendants are needed for cascade deletion. The deletion guard reads
    current occupancy directly through the relational scope and its indexes.
    """
    proposed = {
        name: [*batches.get(name, []), *batches.get(updates, [])]
        for name, updates in (("rooms", "roomUpdates"), ("racks", "rackUpdates"), ("slots", "slotUpdates"))
    }
    room_ids = {item.get("id") for item in proposed["rooms"]} | set(batches.get("roomDeletes", []))
    rack_ids = {item.get("id") for item in proposed["racks"]} | set(batches.get("rackDeletes", []))
    slot_ids = {item.get("id") for item in proposed["slots"]} | set(batches.get("slotDeletes", []))
    room_deletes = batches.get("roomDeletes", [])
    cascade_racks = set(batches.get("rackDeletes", []))
    if room_deletes:
        cascade_racks.update(
            row[0]
            for row in conn.execute(
                """SELECT id FROM racks WHERE room_id IN (SELECT value FROM json_each(?))
                OR json_extract(payload,'$.roomId') IN (SELECT value FROM json_each(?))""",
                (_ids(room_deletes), _ids(room_deletes)),
            )
        )
    rack_ids.update(cascade_racks)
    if cascade_racks:
        slot_ids.update(
            row[0]
            for row in conn.execute(
                """SELECT id FROM cage_slots WHERE rack_id IN (SELECT value FROM json_each(?))
                OR json_extract(payload,'$.rackId') IN (SELECT value FROM json_each(?))""",
                (_ids(cascade_racks), _ids(cascade_racks)),
            )
        )
    slots = _payloads(conn, "cage_slots", slot_ids, "rack_id,row_no,col_no,rowid")
    rack_ids.update(item.get("rackId") for item in [*slots, *proposed["slots"]])
    racks = _payloads(conn, "racks", rack_ids, "room_id,index_no,rowid")
    manual_rack_ids = {item["id"] for item in [*racks, *proposed["racks"]] if item.get("slotNumbering") == "manual"}
    if manual_rack_ids:
        # Uniqueness includes positions saved before the current transaction.
        slots.extend(
            json.loads(row[0])
            for row in conn.execute(
                """SELECT payload FROM cage_slots WHERE rack_id IN (SELECT value FROM json_each(?))
                   AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY rack_id,row_no,col_no,rowid""",
                (_ids(manual_rack_ids), _ids(slot_ids)),
            )
        )
    room_ids.update(item.get("roomId") for item in [*racks, *proposed["racks"]])
    rooms = _payloads(conn, "rooms", room_ids, "rowid")
    return {"rooms": rooms, "racks": racks, "slots": slots}


def infrastructure_deletion_scope(conn, batches):
    """Resolve the room and slot scope SQLite will actually delete."""
    rooms = set(batches.get("roomDeletes", []))
    racks = batches.get("rackDeletes", [])
    slots = batches.get("slotDeletes", [])
    if not (rooms or racks or slots):
        return rooms, []
    rows = conn.execute(
        """WITH removed_racks AS (
               SELECT id,room_id FROM racks WHERE room_id IN (SELECT value FROM json_each(?))
               UNION SELECT id,room_id FROM racks WHERE id IN (SELECT value FROM json_each(?))
           ), removed_slots AS (
               SELECT id,rack_id FROM cage_slots WHERE rack_id IN (SELECT id FROM removed_racks)
               UNION SELECT id,rack_id FROM cage_slots WHERE id IN (SELECT value FROM json_each(?))
           )
           SELECT NULL,room_id FROM removed_racks
           UNION ALL SELECT s.id,r.room_id FROM removed_slots s LEFT JOIN racks r ON r.id=s.rack_id""",
        (_ids(rooms), _ids(racks), _ids(slots)),
    ).fetchall()
    return rooms.union(row[1] for row in rows), [row[0] for row in rows if row[0] is not None]


def has_current_occupancy(conn, slot_ids):
    if not slot_ids:
        return False
    # Check both forms because old structured filters and payload can disagree.
    ids = _ids(slot_ids)
    return bool(
        conn.execute(
            """SELECT 1 FROM occupancies
               WHERE slot_id IN (SELECT value FROM json_each(?)) AND status IN ('active','reserved')
               UNION ALL
               SELECT 1 FROM occupancies WHERE json_extract(payload,'$.slotId') IN (SELECT value FROM json_each(?))
               AND json_extract(payload,'$.status') IN ('active','reserved') LIMIT 1""",
            (ids, ids),
        ).fetchone()
    )


def entity_batches(collection, method, item_id, item):
    prefix = {"rooms": "room", "racks": "rack", "slots": "slot"}[collection]
    key = collection if method == "POST" else prefix + ("Deletes" if method == "DELETE" else "Updates")
    return {key: [item_id] if method == "DELETE" else [item]}
