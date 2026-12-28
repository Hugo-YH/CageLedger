"""Plan cloud release verification against the last reachable stable tag, without running tests."""

import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from release_runtime import require

STABLE = re.compile(r"v\d+\.\d+\.\d+")
VERSION_FILES = {"src/react/version.ts", "src/react/releaseNotesDocs.ts", "src/react/releaseNotesVersions.ts"}
SMOKE = "tests/e2e/visual-system.spec.ts"


@dataclass(frozen=True)
class Area:
    # Prefixes for Vitest paths, Python test modules and Chromium scenarios.
    # The last column names whole files from the independent @compat catalog.
    frontend: str
    backend: str
    scenarios: str
    compatibility: str = ""


# Keep cross-language and lazy-loaded dependencies explicit. A single prefix may
# select multiple suites, e.g. intake includes split delivery, recognition and printing.
AREAS = {
    "version": Area("api/releaseAnnouncement features/shell/releaseAnnouncement", "", "release-announcement"),
    "verification": Area("", "verification_ linux_test_guard release_environment release_pipeline", "visual-system"),
    "delivery": Area(
        "", "release_ cloud_ gitea_ container_package offline_package runtime_image frontend_build docker_local", ""
    ),
    "portal": Area("", "", "project-home"),
    "receipts": Area(
        "features/intake/components/IntakeReceipt features/intake/hooks/useIntakeBatch features/intake/hooks/useIntakePrint print/intake api/intakeFlow",
        "intake_arrival intake_code intake_transaction cage_card reception",
        "intake-split-delivery intake-receipt intake-print reception husbandry",
        "loading-feedback",
    ),
    "recognition": Area(
        "features/intake api/intakeImage domain/intake",
        "intake_ai intake_recognition intake_identifier intake_field intake_reconciliation intake_incoming",
        "intake-identifier intake-image intake-recognition intake-duplicates",
        "loading-feedback",
    ),
    "billing-layout": Area(
        "features/billing/billingViews features/billing/components/Settlement",
        "",
        "billing-toolbar settlement-desktop-ux mobile-quantity",
        "settlement-desktop-ux",
    ),
    "intake": Area(
        "features/intake api/intake domain/intake print/intake",
        "intake_ cage_card candidate_ reception",
        "intake reception husbandry",
        "date-column-filters loading-feedback",
    ),
    "cages": Area(
        "features/cages api/cage domain/cages features/scanner",
        "cage_ intake_code intake_arrival",
        "cage scanner public-scan intake-split-delivery",
        "desktop-compat permissions",
    ),
    "reception": Area(
        "features/reception api/reception features/intake",
        "reception intake_arrival cage_card",
        "reception intake-receipt intake-split-delivery",
        "loading-feedback",
    ),
    "husbandry": Area("features/billing/husbandry", "husbandry_ intake_arrival", "husbandry", "date-column-filters"),
    "quarantine": Area("features/quarantine api/quarantine", "quarantine", "quarantine", "quarantine-experience"),
    "inspection": Area(
        "features/animal-management api/animalManagement domain/inspection",
        "animal_inspection catalog_",
        "inspection settings-inspection",
        "inspection-catalog",
    ),
    "dashboard": Area("features/dashboard api/dashboard", "dashboard_", "dashboard", "accessibility"),
    "assistant": Area(
        "features/assistant api/assistant features/settings/Assistant",
        "assistant_ ai_model ai_transport",
        "assistant",
        "desktop-compat",
    ),
    "feedback": Area(
        "features/feedback api/feedback",
        "feedback",
        "feedback settings-feedback dashboard-cages-feedback data-settings-feedback",
        "desktop-compat",
    ),
    "researchers": Area(
        "features/researchers api/researchers domain/personNames",
        "researcher principal_ person_filters",
        "researchers person-names principal-identities",
        "permissions",
    ),
    "settings": Area(
        "features/settings api/dataQuality api/infrastructure api/systemFeatures",
        "settings_ infrastructure data_quality system_ user_audit audit_ performance_",
        "settings system- data-quality user-audit",
        "permissions",
    ),
    "security": Area(
        "features/auth features/settings api/session api/userAudit api/client",
        "account_ auth_ login_ bootstrap_ http_security user_audit audit_ settlement_summary_permissions workflow_withdrawal_permissions",
        "login-navigation permissions user-audit settlement-lock workflow-withdrawal",
        "permissions",
    ),
    "billing": Area(
        "features/billing api/billing api/quantity api/settlements api/useSettlement domain/quantity domain/settlement print/settlement print/quantity",
        "billing_ candidate_ custom_billing frozen_batch money_fields monthly_billing quantity_ settlement_ workflow_ obligation_ business_rules",
        "billing- quantity settlement- mobile-quantity workflow-actions",
        "quantity settlement-desktop-ux async-feedback",
    ),
    "workflows": Area(
        "features/workflows api/useBatchAdvance domain/workflow domain/reimbursement",
        "workflow_ reimbursement_ billing_workflow settlement_ obligation_",
        "workflow- ledger-claims mobile-workflow settlement-lock",
        "workflow-actions async-feedback",
    ),
    "technical": Area(
        "features/technical-services api/technicalServices domain/technical print/technical",
        "technical_ billing_ money_fields",
        "technical-services settlement-",
        "settlement-desktop-ux",
    ),
    "iacuc": Area(
        "domain/iacuc api/iacuc features/billing",
        "iacuc_ quantity_ billing_",
        "quantity settlement- intake-identifier",
        "quantity",
    ),
    "print": Area(
        "print/ features/billing/hooks/usePdf",
        "pdf_ settlement_ quarantine_pdf reception_certificate",
        "intake-print settlement-candidates quantity-paper reception-certificate",
        "settlement-desktop-ux",
    ),
    "ui": Area(
        "components/ hooks/ features/shell",
        "",
        "antd-input desktop-compat accessibility dialog-motion filter-motion zz-ant-system-audit",
        "desktop-compat",
    ),
}

# Match specific subdomains before their containers. Unrecognised application
# paths and shared security/DB foundations take the conservative route below.
ROUTES = (
    (r"project-home", "portal"),
    (r"husbandry", "husbandry"),
    (r"animal[-_]?management|animal[-_]?inspection|inspection|catalog", "inspection"),
    (r"intake", "intake"),
    (r"scanner|cage|rackLayout", "cages"),
    (r"reception", "reception"),
    (r"quarantine", "quarantine"),
    (r"dashboard", "dashboard"),
    (r"assistant", "assistant"),
    (r"feedback", "feedback"),
    (r"researcher|personNames|principal", "researchers"),
    (r"technical[-_]?service", "technical"),
    (r"(?:read_)?(?:billing|settlement|quantity)|useSettlement|monthly_summary|fundingBook", "billing"),
    (r"(?:read_)?(?:workflow|reimbursement)|useBatchAdvanceWorkflow", "workflows"),
    (r"iacuc", "iacuc"),
    (r"data[-_]?quality|system[-_]?features|infrastructure|settings|administration", "settings"),
    (r"auth|login|session|userAudit", "security"),
)
DOMAIN_PATH = re.compile(
    r"^(?:src/(?:react/(?:features|api|print)|domain|contracts|styles/features)|"
    r"server_app/(?:domains|repositories|services|web(?:/route_definitions)?))/(.+)"
)


def git(repo, *args):
    return subprocess.check_output(["git", *args], cwd=repo, text=True)


def baseline(repo, requested):
    if requested:
        value = git(repo, "rev-parse", "--verify", "--end-of-options", requested + "^{commit}").strip()
        require(git(repo, "merge-base", value, "HEAD").strip() == value, "基线必须是当前版本的祖先提交")
        return requested, value
    if git(repo, "rev-parse", "--is-shallow-repository").strip() == "true":
        return None, None
    tags = git(repo, "tag", "--merged", "HEAD", "--sort=-version:refname", "--list", "v*").splitlines()
    tag = next((tag for tag in tags if STABLE.fullmatch(tag)), None)
    return (tag, git(repo, "rev-parse", tag + "^{commit}").strip()) if tag else (None, None)


def package_change(repo, base, path):
    """Ignore only version fields, never a concurrent dependency or build change."""
    try:
        old = json.loads(git(repo, "show", f"{base}:{path}"))
        new = json.loads((repo / path).read_text())
        for data in (old, new):
            data.pop("version", None)
            if path == "package-lock.json":
                data["packages"][""].pop("version", None)
            else:
                data.pop("build", None)
        if old == new:
            return "version"
        if path == "package.json":
            for data in (old, new):
                for key in list(data["scripts"]):
                    if key.startswith(("verify:", "test:")):
                        del data["scripts"][key]
            if old == new:
                return "verification"
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError):
        pass
    return None


def areas_for(path):
    if path in VERSION_FILES:
        return {"version"}
    if path.startswith(
        ("scripts/verification_", "scripts/verify_local.", "scripts/test_desktop_compat.", "scripts/linux_test_guard.")
    ):
        return {"verification"}
    if path.startswith(
        (
            "scripts/release_",
            "scripts/cloud_",
            "scripts/container_archive.",
            "scripts/build_container_package.",
            "scripts/gitea_",
            "scripts/runtime_image.",
            "scripts/frontend_build.",
        )
    ):
        return {"delivery", "verification"}
    if path == "src/styles/features/billing.css":
        return {"billing-layout"}
    if path.startswith(("src/react/components/", "src/styles/", "src/theme/")) and not path.startswith(
        "src/styles/features/"
    ):
        return {"ui"}
    if path.startswith(
        (
            "server_app/db.",
            "server_app/persistence/",
            "server_app/legacy.",
            "server_app/web/handler",
            "server_app/web/origin.",
            "server_app/web/login_throttle.",
        )
    ):
        return set()
    if path == "server_app/pdf/animal_inspection.py":
        return {"inspection", "print"}
    if path == "server_app/pdf/technical_services.py":
        return {"technical", "billing", "print"}
    if path.startswith("server_app/pdf/"):
        return {"print", "billing", "technical", "inspection"}
    if path == "server_app/domains/intake/arrival_rounds.py" or path.startswith(
        (
            "src/react/features/intake/components/IntakeReceipt",
            "src/react/features/intake/components/intakeReceipt",
        )
    ):
        return {"receipts"}
    if path.startswith(
        (
            "server_app/domains/intake/recognition_",
            "server_app/domains/intake/identifier_recognition",
            "src/react/features/intake/components/IntakeRecognition",
            "src/react/features/intake/hooks/useIntakeRecognition",
        )
    ):
        return {"recognition"}
    if path.startswith(("src/react/features/billing/husbandry/", "src/react/features/billing/Husbandry")):
        return {"husbandry"}
    match = DOMAIN_PATH.match(path)
    if not match:
        return set()
    rel = match[1]
    result = set()
    for pattern, area in ROUTES:
        if re.match(pattern, rel, re.I):
            result.add(area)
            break
    if not result:
        return set()
    if path.startswith("src/react/print/") or re.search(r"(?:Pdf|Print|_pdf|_export)", path):
        result.add("print")
    if re.search(r"(?:^|/)(?:auth[./_]|audit)|permission|access_control|users|roles|security", path, re.I):
        result.add("security")
    if path.endswith(".css"):
        return result
    if result & {"billing", "technical", "workflows"}:
        result.update(("billing", "workflows", "security"))
    if "billing" in result:
        result.add("print")
    return result


def expand_tests(files, areas):
    selected = {"frontend": set(), "backend": set(), "browser": set(), "compatibility": set()}
    for name in sorted(areas):
        area = AREAS[name]
        for layer, tokens in vars(area).items():
            if not tokens:
                continue
            if layer == "compatibility":
                matches = {"tests/e2e/" + token + ".spec.ts" for token in tokens.split()}
                require(matches <= files, f"{name} 兼容测试缺失：{sorted(matches - files)}")
            else:
                prefixes = tuple(tokens.split())
                if layer == "frontend":
                    matches = {
                        p
                        for p in files
                        if p.endswith((".test.ts", ".test.tsx"))
                        and p.removeprefix("src/react/").removeprefix("src/").startswith(prefixes)
                    }
                elif layer == "backend":
                    matches = {
                        p
                        for p in files
                        if p.endswith(".py")
                        and p.startswith("tests/test_")
                        and p.removeprefix("tests/test_").startswith(prefixes)
                    }
                else:
                    matches = {
                        p
                        for p in files
                        if p.endswith(".spec.ts")
                        and p.startswith("tests/e2e/")
                        and p.removeprefix("tests/e2e/").startswith(prefixes)
                    }
            require(matches, f"{name} 未找到 {layer} 目标，请修正映射或显式 --full")
            selected["browser" if layer == "scenarios" else layer].update(matches)
    return selected


def release_plan(repo: Path, requested=None, *, force_full=False):
    name, base = baseline(repo, requested)
    head = git(repo, "rev-parse", "HEAD").strip()
    # --no-renames makes both sides of moves participate in selection.
    paths = set(git(repo, "diff", "--no-renames", "--name-only", "-z", base or "HEAD", "--").split("\0"))
    paths.update(git(repo, "ls-files", "-z", "--others", "--exclude-standard").split("\0"))
    paths.discard("")
    plan = {"base": name, "base_commit": base, "head": head, "changed": sorted(paths)}
    reasons = []
    if not base:
        reasons.append("没有可信的正式标签或检出过浅")
    if force_full:
        reasons.append("显式要求全量检查")
    areas = set()
    direct = {"frontend": set(), "backend": set(), "browser": set()}
    mapping = {}
    if reasons:
        return dict(plan, scope="full", reasons=reasons)
    for path in sorted(paths):
        if path.endswith(".md"):
            continue
        if path.endswith((".test.ts", ".test.tsx")):
            layer = "frontend"
        elif path.startswith("tests/test_") and path.endswith(".py"):
            layer = "backend"
        elif path.startswith("tests/e2e/") and path.endswith(".spec.ts"):
            layer = "browser"
        else:
            layer = None
        if layer:
            if (repo / path).is_file():
                direct[layer].add(path)
            else:
                reasons.append(f"删除测试：{path}")
            continue
        if path.startswith("src/") and path.endswith((".ts", ".tsx")):
            for suffix in (".test.ts", ".test.tsx"):
                sibling = str(Path(path).with_suffix(suffix))
                if (repo / sibling).is_file():
                    direct["frontend"].add(sibling)
        if path in {"package.json", "package-lock.json"}:
            area = package_change(repo, base, path)
            affected = {area} if area else set()
        else:
            affected = areas_for(path)
        if not affected:
            reasons.append(f"跨模块或尚未映射：{path}")
        else:
            areas.update(affected)
            mapping[path] = sorted(affected)
    if reasons:
        return dict(plan, scope="full", reasons=reasons)
    if not paths:
        areas.add("version")
    if not areas and not any(direct.values()):
        return dict(plan, scope="docs", reasons=["仅 Markdown 文档"])
    files = set(git(repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0"))
    files = {path for path in files if path and (repo / path).is_file()}
    tests = expand_tests(files, areas)
    # Pure styling does not change server behavior. Mixed changes keep every
    # server suite selected by code, including any directly edited test files.
    if mapping and all(path.endswith(".css") or affected == ["version"] for path, affected in mapping.items()):
        tests["backend"].clear()
    for key, targets in direct.items():
        tests[key].update(targets)
    if areas or tests["browser"]:
        require(SMOKE in files, "缺少启动冒烟用例")
        tests["browser"].add(SMOKE)
        tests["compatibility"].add(SMOKE)
    return dict(
        plan, scope="affected", areas=sorted(areas), mapping=mapping, **{k: sorted(v) for k, v in tests.items()}
    )
