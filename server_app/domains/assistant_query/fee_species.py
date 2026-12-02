"""Attribute already allocated charges using the evidence that produced the bill."""

from server_app.domains.billing.charging import dates_in_month
from server_app.domains.billing.profiles import BILLING_RULES, billing_profile_for_room, infer_billing_item_from_room
from server_app.domains.intake.animal_species import canonical_species

from .feeding_fee import FROZEN_SOURCE, _cents

MONTH_COUNTS = {
    "totalAnimalDays": "animalCount",
    "totalCageDays": "cageCount",
    "totalFreeCageDays": "freeCages",
    "totalBillableCageDays": "billableCages",
    "totalTier1CageDays": "tier1BillableCages",
    "totalTier2CageDays": "tier2BillableCages",
}
ALLOCATED_COUNTS = ("freeCages", "billableCages", "billableAnimals", "tier1BillableCages", "tier2BillableCages")


def _live_room_species(rooms):
    species = {}
    for room in rooms:
        item = room.get("defaultBillingItem")
        if (
            canonical_species(room.get("defaultSpecies"))
            or (isinstance(item, str) and item in BILLING_RULES)
            or infer_billing_item_from_room(room)
        ):
            species[room.get("id")] = billing_profile_for_room(room)["species"]
    return species


def species_entries(entries, species, rooms):
    # Historical snapshots carry their own classification. A live calculator can
    # supply a default tariff even when the original room has disappeared.
    room_species = _live_room_species(rooms) if rooms is not None else None
    selected = []
    for entry in entries:
        raw = entry.get("species")
        item = entry.get("billingItem")
        billed = BILLING_RULES.get(item, {}).get("species") if isinstance(item, str) else None
        recorded = canonical_species(raw) if isinstance(raw, str) else None
        if raw not in (None, "") and (not recorded or (billed and billed != recorded)):
            return None
        code = recorded or billed
        if code is None or (room_species is not None and room_species.get(entry.get("roomId")) != code):
            return None
        if code == species:
            selected.append(entry)
    return selected


def _count_matches(total, rows, field):
    if total is None:
        return True
    counts = [row.get(field) for row in rows]
    return type(total) is int and all(type(count) is int and count >= 0 for count in counts) and sum(counts) == total


def frozen_species_issue(statement, lines, month, cutoff):
    if not cutoff:
        if statement.get("sourceType") == FROZEN_SOURCE:
            dates = dates_in_month(month)
            if len(lines) != len(dates) or {line.get("date") for line in lines} != set(dates):
                return "冻结账单缺少可核对的完整逐日记录。"
        for header, field in MONTH_COUNTS.items():
            if not _count_matches(statement.get(header), lines, field):
                return "冻结账单的月度数量与逐日记录无法核对。"
    for line in lines:
        entries = line["iacucBreakdown"]
        if line.get("amount") is not None and _cents([line["amount"]]) != _cents(
            e.get("payableAmount") for e in entries
        ):
            return "冻结账单的逐日应缴金额与分项明细无法核对。"
        if any(not _count_matches(line.get(field), entries, field) for field in ALLOCATED_COUNTS):
            return "冻结账单的逐日减免或计费数量与分项明细无法核对。"
    return None
