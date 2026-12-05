import os
from pathlib import Path


def _env_int(name, default, minimum, maximum):
    try:
        value = int(os.environ.get(name, str(default)))
    except ValueError:
        return default
    return min(max(value, minimum), maximum)


def _env_float(name, default, minimum, maximum):
    try:
        value = float(os.environ.get(name, str(default)))
    except ValueError:
        return default
    return min(max(value, minimum), maximum)


def _env_bool(name, default=False):
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


ROOT = Path(__file__).resolve().parent.parent
WEB_DIST_PATH = ROOT / "web-dist"
_configured_db_path = os.environ.get("CAGELEDGER_DB", "").strip()
DATA_ROOT = Path(
    os.environ.get("CAGELEDGER_DATA_ROOT", _configured_db_path and Path(_configured_db_path).parent or ROOT / "data")
)
DB_PATH = Path(_configured_db_path or DATA_ROOT / "database" / "cageledger.sqlite")
LOG_DIR = Path(os.environ.get("CAGELEDGER_LOG_DIR", "").strip() or DATA_ROOT / "logs")
LOG_PERSISTENCE_ENABLED = _env_bool("CAGELEDGER_LOG_PERSISTENCE_ENABLED", True)
LOG_MAX_BYTES = _env_int("CAGELEDGER_LOG_MAX_BYTES", 10 * 1024 * 1024, 64 * 1024, 100 * 1024 * 1024)
LOG_FILE_COUNT = _env_int("CAGELEDGER_LOG_FILE_COUNT", 365, 2, 1000)
LOG_RETENTION_DAYS = _env_int("CAGELEDGER_LOG_RETENTION_DAYS", 90, 1, 3650)
LOG_TOTAL_MAX_BYTES = _env_int("CAGELEDGER_LOG_TOTAL_MAX_BYTES", 1024**3, 2 * LOG_MAX_BYTES, 10 * 1024**3)
QUARANTINE_FILES_PATH = DATA_ROOT / "files" / "quarantine"
INTAKE_RECOGNITION_IMAGES_PATH = DATA_ROOT / "files" / "intake" / "recognition"
RECEPTION_CERTIFICATE_FILES_PATH = DATA_ROOT / "files" / "reception" / "certificates"
RECEPTION_PDFINFO_BIN = os.environ.get("CAGELEDGER_PDFINFO_BIN", "").strip()
RECEPTION_PDFTOPPM_BIN = os.environ.get("CAGELEDGER_PDFTOPPM_BIN", "").strip()
RECEPTION_CERTIFICATE_PAGE_TIMEOUT_SECONDS = _env_int("CAGELEDGER_CERTIFICATE_PAGE_TIMEOUT_SECONDS", 90, 15, 180)
RECEPTION_CERTIFICATE_RENDER_TIMEOUT_SECONDS = max(
    RECEPTION_CERTIFICATE_PAGE_TIMEOUT_SECONDS,
    _env_int("CAGELEDGER_CERTIFICATE_RENDER_TIMEOUT_SECONDS", 300, 90, 600),
)
FEEDBACK_FILES_PATH = DATA_ROOT / "files" / "feedback"
PDF_EXPORT_MAX_PENDING = _env_int("CAGELEDGER_PDF_MAX_PENDING", 32, 1, 128)
PDF_RENDER_MAX_PENDING = _env_int("CAGELEDGER_PDF_RENDER_MAX_PENDING", 32, 1, 128)
HTTP_MAX_WORKERS = _env_int("CAGELEDGER_HTTP_MAX_WORKERS", 32, 1, 256)
HEAVY_MAX_WORKERS = _env_int("CAGELEDGER_HEAVY_MAX_WORKERS", 1, 1, 8)
SQLITE_CACHE_KIB = _env_int("CAGELEDGER_SQLITE_CACHE_KIB", 80000, 1024, 262144)
SQLITE_MMAP_BYTES = _env_int("CAGELEDGER_SQLITE_MMAP_BYTES", 268435456, 0, 1073741824)
PDF_CACHE_PATH = Path(os.environ.get("CAGELEDGER_PDF_CACHE", DATA_ROOT / "cache" / "pdf"))
PDF_CACHE_MAX_BYTES = _env_int("CAGELEDGER_PDF_CACHE_MAX_BYTES", 512 * 1024 * 1024, 1024 * 1024, 10 * 1024**3)
PDF_CACHE_TTL_SECONDS = _env_int("CAGELEDGER_PDF_CACHE_TTL_SECONDS", 30 * 24 * 60 * 60, 60, 365 * 24 * 60 * 60)
ANIMAL_INSPECTION_ATTACHMENTS_PATH = Path(
    os.environ.get(
        "CAGELEDGER_ANIMAL_INSPECTION_ATTACHMENTS", DATA_ROOT / "files" / "animal-inspections" / "attachments"
    )
)
ANIMAL_INSPECTION_IMAGES_PATH = Path(
    os.environ.get(
        "CAGELEDGER_ANIMAL_INSPECTION_IMAGES", DATA_ROOT / "files" / "animal-inspections" / "reference-images"
    )
)
REIMBURSEMENT_ATTACHMENTS_PATH = Path(
    os.environ.get("CAGELEDGER_REIMBURSEMENT_ATTACHMENTS", DATA_ROOT / "files" / "reimbursements" / "attachments")
)
ANIMAL_INSPECTION_CATALOG_PATH = ROOT / "server_app" / "resources" / "animal_inspection" / "v1"
IACUC_INDEX_PATH = Path(os.environ.get("CAGELEDGER_IACUC_INDEX", DATA_ROOT / "indexes" / "iacuc" / "index.json"))
LEGACY_IACUC_INDEX_PATH = ROOT / "src" / "iacuc-data.local.json"
HOST = os.environ.get("CAGELEDGER_HOST", "0.0.0.0")
PORT = _env_int("CAGELEDGER_PORT", 5173, 1, 65535)
# File uploads reserve a small multipart envelope beyond the 10 MiB per-image limit.
# Multipart endpoints apply their own file-type and size limits. The largest current
# upload is a 30 MiB reimbursement attachment plus its multipart envelope.
MAX_BODY_BYTES = 32 * 1024 * 1024
SESSION_COOKIE = "cageledger_session"
SESSION_TTL_DAYS = _env_int("CAGELEDGER_SESSION_TTL_DAYS", 14, 1, 365)
SESSION_COOKIE_SECURE = _env_bool("CAGELEDGER_COOKIE_SECURE")
LOGIN_FAILURE_LIMIT = _env_int("CAGELEDGER_LOGIN_FAILURE_LIMIT", 8, 3, 100)
LOGIN_IP_FAILURE_LIMIT = _env_int("CAGELEDGER_LOGIN_IP_FAILURE_LIMIT", 40, 5, 1000)
LOGIN_FAILURE_WINDOW_SECONDS = _env_int("CAGELEDGER_LOGIN_FAILURE_WINDOW_SECONDS", 300, 30, 3600)
SLOW_REQUEST_THRESHOLD_MS = _env_float("CAGELEDGER_SLOW_REQUEST_MS", 500, 1, 600_000)
SLOW_DATABASE_THRESHOLD_MS = _env_float("CAGELEDGER_SLOW_DATABASE_MS", 100, 1, 600_000)
PERFORMANCE_HISTORY_ENABLED = _env_bool("CAGELEDGER_PERFORMANCE_HISTORY_ENABLED", True)
PERFORMANCE_HISTORY_INTERVAL_SECONDS = _env_int("CAGELEDGER_PERFORMANCE_HISTORY_INTERVAL_SECONDS", 300, 60, 86400)
PERFORMANCE_HISTORY_RETENTION_DAYS = _env_int("CAGELEDGER_PERFORMANCE_HISTORY_RETENTION_DAYS", 1095, 30, 3650)
CORS_ALLOWED_ORIGINS = frozenset(
    origin.strip().rstrip("/")
    for origin in os.environ.get("CAGELEDGER_CORS_ALLOWED_ORIGINS", "").split(",")
    if origin.strip()
)


def frontend_root():
    if os.environ.get("CAGELEDGER_DEV_ASSETS", "").strip().lower() in {"1", "true", "yes", "on"}:
        return ROOT
    return WEB_DIST_PATH if (WEB_DIST_PATH / "index.html").exists() else ROOT


DEFAULT_ADMIN_USERNAME = os.environ.get("CAGELEDGER_ADMIN_USERNAME", "admin")
DEFAULT_ADMIN_PASSWORD = os.environ.get("CAGELEDGER_ADMIN_PASSWORD", "admin123")
ENVIRONMENT = os.environ.get("CAGELEDGER_ENV", "development").strip().lower()

CAGELEDGER_REVISION = os.environ.get("CAGELEDGER_REVISION", os.environ.get("CAGELEDGER_VERSION", "")).strip()
CAGELEDGER_VERSION = CAGELEDGER_REVISION
CAGELEDGER_APP_VERSION = os.environ.get("CAGELEDGER_APP_VERSION", "").strip()
CAGELEDGER_APP_BUILD = os.environ.get("CAGELEDGER_APP_BUILD", "").strip()
CAGELEDGER_ORGANIZATION = os.environ.get("CAGELEDGER_ORGANIZATION", "中山大学中山眼科中心").strip()
CAGELEDGER_DEPARTMENT = os.environ.get("CAGELEDGER_DEPARTMENT", "实验动物中心").strip()
CAGELEDGER_DEVELOPER = os.environ.get("CAGELEDGER_DEVELOPER", "Hugo").strip()
CAGELEDGER_CONTACT_EMAIL = os.environ.get("CAGELEDGER_CONTACT_EMAIL", "info@cellnucle.us").strip()
CAGELEDGER_LICENSE = os.environ.get("CAGELEDGER_LICENSE", "Apache-2.0").strip()
CAGELEDGER_COPYRIGHT = os.environ.get(
    "CAGELEDGER_COPYRIGHT",
    f"© 2026 {CAGELEDGER_ORGANIZATION} {CAGELEDGER_DEPARTMENT}. Licensed under Apache-2.0.",
).strip()
CAGELEDGER_REPOSITORY_URL = os.environ.get(
    "CAGELEDGER_REPOSITORY_URL",
    os.environ.get("CAGELEDGER_REPOSITORY", "https://git.cellnucle.us/hugo/cageledger"),
).strip()
CAGELEDGER_FEEDBACK_REPOSITORY_ID = os.environ.get("CAGELEDGER_FEEDBACK_REPOSITORY_ID", "").strip()
CAGELEDGER_BRANCH = os.environ.get("CAGELEDGER_BRANCH", "main")
CAGELEDGER_GITEA_API_URL = os.environ.get("CAGELEDGER_GITEA_API_URL", "").strip()
CAGELEDGER_GITEA_TOKEN = os.environ.get("CAGELEDGER_GITEA_TOKEN", "").strip()
CAGELEDGER_UPDATE_CHECK_ENABLED = _env_bool("CAGELEDGER_UPDATE_CHECK_ENABLED")
DEEPSEEK_API_KEY = os.environ.get("DEEPSEEK_API_KEY", "").strip()
DEEPSEEK_API_URL = os.environ.get("DEEPSEEK_API_URL", "https://api.deepseek.com/chat/completions").strip()
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "").strip() or "deepseek-flash"
DEEPSEEK_ASSISTANT_PRO_MODEL = os.environ.get("DEEPSEEK_ASSISTANT_PRO_MODEL", "").strip()
DEEPSEEK_VISION_MODEL = os.environ.get("DEEPSEEK_VISION_MODEL", "deepseek-flash").strip() or "deepseek-flash"
ASSISTANT_SMART_QUERY = _env_bool("CAGELEDGER_ASSISTANT_SMART_QUERY", True)
DEEPSEEK_TIMEOUT_SECONDS = _env_int("DEEPSEEK_TIMEOUT_SECONDS", 30, 1, 300)
ASSISTANT_MODEL_TURN_TIMEOUT_SECONDS = _env_int("CAGELEDGER_ASSISTANT_MODEL_TURN_TIMEOUT_SECONDS", 45, 1, 300)
