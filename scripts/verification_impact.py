"""Plan cloud release verification against the last reachable stable tag, without running tests."""

import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from release_runtime import require
from verification_dependencies import Consumers, shared_kind
from verification_image import image_plan
from verification_selection import (
    CAPTURES,
    DISPLAY_AREAS,
    FEATURES,
    FIXTURE,
    HELPERS,
    browser_case_plan,
    browser_edits,
    covered_menu_setup,
    display_edits,
    label_tests,
)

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
    "verification": Area("", "verification_ linux_test_guard release_environment release_pipeline", ""),
    "catalog": Area("", "verification_browsers", "visual-system"),
    "image-check": Area("", "release_smoke cloud_registry docker_local", ""),
    "api-contract": Area("", "api_contracts api_inventory", ""),
    "frontend-contract": Area("", "", ""),
    "navigation": Area(
        "features/shell/ReactWorkspace state/workspace", "", "desktop-compat login-navigation", "desktop-compat"
    ),
    "feature-labels": Area(
        "features/settings/SystemFeaturesView api/systemFeatures", "system_features", "system-features"
    ),
    "feedback-labels": Area("", "", "feedback-diagnostics"),
    "billing-title": Area("features/billing/billingViews", "", "billing-toolbar"),
    "quantity-calendar": Area(
        "print/quantity domain/quantity",
        "quantity_balance quantity_export quantity_opening pdf_exports husbandry_monthly",
        "quantity.spec.ts",
        "quantity",
    ),
    "delivery": Area(
        "", "release_ cloud_ gitea_ container_package offline_package runtime_image frontend_build docker_local", ""
    ),
    "portal": Area("", "", "project-home"),
    "receipts": Area(
        "features/intake/components/IntakeReceipt features/intake/hooks/useIntakeBatch features/intake/hooks/useIntakePrint print/intake api/intakeFlow",
        "intake_arrival intake_code intake_transaction cage_card reception",
        "intake-split-delivery intake-receipt intake-print reception quantity-purchase",
        "loading-feedback",
    ),
    "recognition": Area(
        "features/intake api/intakeImage domain/intake",
        "intake_ai intake_recognition intake_identifier intake_field intake_reconciliation intake_incoming multipart",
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
        "intake reception quantity-purchase",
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
    "husbandry": Area("features/billing/husbandry", "husbandry_", "husbandry"),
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
    if path in {"docs/contracts/api-inventory.json", "scripts/api_inventory.py"}:
        return {"api-contract"}
    if path in {
        "docs/contracts/frontend-lifecycle.json",
        "scripts/check_frontend_lifecycle.mjs",
        "scripts/tests/frontend_lifecycle.test.mjs",
    }:
        return {"frontend-contract"}
    if path.startswith(("scripts/release_smoke", "scripts/setup_cloud_builder.")):
        return {"image-check"}
    if path.startswith(("src/react/features/shell/", "src/react/state/workspace", "src/react/state/WorkspaceMemory")):
        return {"version"} if "announcement" in path.lower() else {"navigation"}
    if path == "server_app/pdf/quantity_document.py":
        return {"quantity-calendar"}
    if path == "server_app/web/multipart.py":
        return {"recognition", "workflows", "billing"}
    if path in {"server_app/web/intake_ai.py", "server_app/web/intake_recognition_merge.py"}:
        return {"recognition"}
    if path == "server_app/domains/state/intake_commands.py":
        return {"intake", "receipts"}
    if path in {"server_app/repositories/intake_codes.py", "server_app/repositories/intake_transactions.py"}:
        return {"receipts"}
    if path == "tests/e2e/compatibility-catalog.json":
        return {"catalog"}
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


def expand_tests(files, areas, *, backend_areas=None):
    selected = {"frontend": set(), "backend": set(), "browser": set(), "compatibility": set()}
    for name in sorted(areas):
        area = AREAS[name]
        for layer, tokens in vars(area).items():
            if not tokens or (layer == "backend" and backend_areas is not None and name not in backend_areas):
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


def test_layer(path):
    if path.endswith((".test.ts", ".test.tsx")):
        return "frontend"
    if path.startswith("tests/test_") and path.endswith(".py"):
        return "backend"
    if path.startswith("tests/e2e/") and path.endswith(".spec.ts"):
        return "browser"
    return None


def release_plan(repo: Path, requested=None, *, force_full=False):
    plan, resolved = select_tests(repo, requested, force_full=force_full)
    return {**plan, "image": image_plan(plan, resolved)}


def select_tests(repo, requested, *, force_full):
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
    dependencies = {}
    resolved = {}
    if reasons:
        return dict(plan, scope="full", reasons=reasons, dependencies=dependencies), resolved
    files = set(git(repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0"))
    files = {path for path in files if path and (repo / path).is_file()}
    consumers = Consumers(repo, base, files)
    try:
        labels = display_edits(repo, base, paths & files)
        for path in (paths & files).union(label_tests(repo, files, labels)):
            if layer := test_layer(path):
                direct[layer].add(path)
        direct["browser"], traces, opt_in = browser_edits(repo, base, files, paths, direct["browser"])
        dependencies.update(traces)
    except (OSError, ValueError, SyntaxError, subprocess.SubprocessError) as error:
        reasons.append(f"无法确认文案或浏览器测试的影响范围：{type(error).__name__}")
        return dict(plan, scope="full", reasons=reasons, dependencies=dependencies), resolved
    for path in sorted(paths):
        if path.endswith(".md"):
            continue
        if path in traces or path in opt_in:
            continue
        if path in HELPERS | CAPTURES:
            reasons.append(f"共享测试文件超出可追踪的范围或已删除：{path}")
            continue
        if test_layer(path):
            if path not in files:
                reasons.append(f"删除测试：{path}")
            continue
        if path.startswith("src/") and path.endswith((".ts", ".tsx")):
            for suffix in (".test.ts", ".test.tsx"):
                sibling = str(Path(path).with_suffix(suffix))
                if (repo / sibling).is_file():
                    direct["frontend"].add(sibling)
        if path in labels and path in DISPLAY_AREAS:
            affected = {DISPLAY_AREAS[path]}
        elif path in {"package.json", "package-lock.json"}:
            area = package_change(repo, base, path)
            affected = {area} if area else set()
        else:
            affected = areas_for(path)
        kind = shared_kind(path)
        if not affected and kind:
            try:
                trace = consumers.resolve(path, kind, areas_for)
            except (OSError, SyntaxError, ValueError, ImportError, subprocess.CalledProcessError):
                reasons.append(f"无法解析共享依赖：{path}")
                continue
            dependencies[path] = trace
            for caller in trace["consumers"]:
                if layer := test_layer(caller):
                    direct[layer].add(caller)
                    continue
                related = areas_for(caller)
                if not related:
                    reasons.append(f"共享文件的调用方尚未映射：{path} → {caller}")
                else:
                    affected.update(related)
                    resolved[caller] = sorted(related)
        elif affected and path not in labels:
            resolved[path] = sorted(affected)
        if not affected:
            reasons.append(f"未找到可验证的业务范围：{path}")
        else:
            areas.update(affected)
            mapping[path] = sorted(affected)
    if reasons:
        return dict(plan, scope="full", reasons=reasons, dependencies=dependencies), resolved
    if not paths:
        areas.add("version")
    if not areas and not any(direct.values()) and not opt_in:
        return dict(plan, scope="docs", reasons=["仅 Markdown 文档"]), resolved
    # A logic change in another file of the same domain still selects its full backend coverage.
    backend_areas = {
        area
        for path, names in mapping.items()
        if not path.endswith(".css") and (path not in labels or path == FEATURES)
        for area in names
    }
    tests = expand_tests(files, areas, backend_areas=backend_areas)
    case_targets = {}
    menu_checks = {}
    if direct["browser"]:
        # A concurrent business, CSS or infrastructure change overrides narrower label/test hits.
        broad = {area for path, names in mapping.items() if path not in labels for area in names}
        protected = expand_tests(files, broad, backend_areas=set())
        candidates = direct["browser"] - protected["browser"] - protected["compatibility"]
        case_targets = browser_case_plan(repo, base, paths, candidates, labels, dependencies)
        menu_checks = covered_menu_setup(
            case_targets, labels, traces.get(FIXTURE, {}), paths | tests["browser"] | tests["compatibility"]
        )
        for path in list(case_targets):
            if not case_targets[path]:
                direct["browser"].remove(path)
                del case_targets[path]
    for key, targets in direct.items():
        tests[key].update(targets)
    if tests["browser"] or tests["compatibility"]:
        require(SMOKE in files, "缺少启动冒烟用例")
        if SMOKE in case_targets or SMOKE not in tests["browser"] | tests["compatibility"]:
            case_targets.setdefault(SMOKE, []).append({"tag": "compat-startup-motion"})
        tests["browser"].add(SMOKE)
        tests["compatibility"].add(SMOKE)
    return dict(
        plan,
        scope="affected",
        areas=sorted(areas),
        mapping=mapping,
        changed_tests=sorted(path for path in paths if test_layer(path) and path not in opt_in),
        display_only=sorted(labels),
        browser_cases=case_targets,
        menu_checks=menu_checks,
        opt_in=opt_in,
        dependencies=dependencies,
        **{k: sorted(v) for k, v in tests.items()},
    ), resolved
