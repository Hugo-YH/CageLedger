"""Physical deliveries are events, separate from completed-order verification and housing."""

from collections.abc import Sequence

from .report_daily import location


def known_delivery(source):
    # Older unsplit orders use the reservation as a *suggestion*. It must
    # never be included in actual quantities without matching registration.
    reported = source.get("actualQuantity")
    verified = source.get("quantity") if source.get("verified") else None
    return reported, verified, reported if reported is not None else verified


def delivery_row(source):
    reported, verified, known = known_delivery(source)
    if source.get("incomplete"):
        status = "尚未收齐"
    elif verified is None:
        status = "待核实" if reported is not None else "缺实收只数"
    elif reported is not None and verified != reported:
        status = "两次登记不一致"
    else:
        status = "已核实"
    return {
        **location(source),
        "period": source["receiptDate"][:7],
        "batchNo": source["batchNo"],
        "batchId": source["batchId"],
        "receiptDate": source["receiptDate"],
        "receiptId": source.get("receiptId", ""),
        "actualQuantity": reported,
        "received": verified,
        "delivered": known,
        "status": status,
    }


class DeliveryRows(Sequence):
    """Keep one position per event. Do not expand every delivery for the first screen."""

    def __init__(self, sources):
        self.sources = sources

    def __len__(self):
        return len(self.sources)

    def __getitem__(self, index):
        if isinstance(index, slice):
            return [delivery_row(s) for s in self.sources[index]]
        return delivery_row(self.sources[index])

    def plan(self, positions):
        return [positions[id(s)] for s in self.sources]
