"""Only production paths can add business fixtures to the final archive check."""

from collections import defaultdict
from pathlib import PurePosixPath

from release_smoke_probe import SCENARIOS


def scenarios_for(path, areas):
    file = PurePosixPath(path).stem.lower()
    if path.endswith(".css"):
        return set()
    if path == "server_app/web/read_quantity_actions.py":
        return {"monthly", "reports"}
    if path == "server_app/web/multipart.py":
        return {"upload", "monthly", "reports"}
    if "husbandry" in areas:
        if not path.startswith("server_app/") or file == "monthly_cages":
            return {"monthly"} if not path.startswith("src/contracts/") else {"monthly", "reports"}
        if file in {"repository", "routes", "service", "workbook", "__init__", "ledger", "projection", "report_daily"}:
            return {"monthly", "reports"}
        if file == "arrivals":
            return {"monthly", "receipts", "reports"}
        if file in {"report_arrivals", "deliveries"}:
            return {"receipts", "reports"}
        return {"reports"}
    if "quantity-calendar" in areas:
        return {"monthly"}
    if "receipts" in areas:
        return {"receipts"}
    if "recognition" in areas:
        return {"upload"}
    if "intake" in areas:
        if file in {"routes", "service", "repository", "intake", "intakeflow"}:
            return {"receipts", "upload"}
        if any(token in file for token in ("receipt", "arrival", "batch", "print", "qr", "card")):
            return {"receipts"}
        if any(token in file for token in ("recognition", "upload", "image")):
            return {"upload"}
    if set(areas) & {"cages", "reception"} and any(
        token in file for token in ("service", "receipt", "batch", "print", "code", "card")
    ):
        return {"receipts"}
    if path.startswith(("server_app/domains/quantity/", "server_app/repositories/quantity")):
        return {"monthly", "reports"}
    return set()


def image_plan(plan, resolved):
    causes = defaultdict(set)
    causes["core"].add("每个新镜像都核对版本、平台、服务、登录和静态资源")
    if plan["scope"] == "full":
        for name in SCENARIOS:
            if name != "core":
                causes[name].update(plan["reasons"])
    else:
        for path, areas in resolved.items():
            for scenario in scenarios_for(path, areas):
                causes[scenario].add(path)
    return {"scenarios": sorted(causes), "reasons": {key: sorted(causes[key]) for key in sorted(causes)}}
