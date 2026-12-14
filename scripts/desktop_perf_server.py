"""Serve one immutable benchmark build with the real HTTP stack and a throwaway database."""

import os
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


def main():
    root = Path(__file__).resolve().parents[1]
    label = os.environ["UI_DESKTOP_BUILD"]
    if not re.fullmatch("[a-z0-9-]+", label) or os.environ.get("CAGELEDGER_EPHEMERAL_DB") != "1":
        raise ValueError("Expected managed benchmark run")
    public = root / "tmp" / "desktop-performance" / label / "web-dist"
    if not (public / "index.html").is_file() or public.resolve() != public:
        raise ValueError("Missing benchmark build")
    sys.path.insert(0, str(root))
    with TemporaryDirectory(prefix="cageledger-e2e-desktop-") as data:
        os.environ.update(
            CAGELEDGER_DATA_ROOT=data,
            CAGELEDGER_DB=str(Path(data) / "cageledger.sqlite"),
            CAGELEDGER_PORT=os.environ.get("CAGELEDGER_E2E_PORT", "5183"),
            CAGELEDGER_HOST="127.0.0.1",
            CAGELEDGER_ENV="test",
            CAGELEDGER_ADMIN_USERNAME="admin",
            CAGELEDGER_ADMIN_PASSWORD="admin123",
            CAGELEDGER_UPDATE_CHECK_ENABLED="false",
            CAGELEDGER_REPOSITORY_URL="http://127.0.0.1:1/test/feedback",
            CAGELEDGER_GITEA_TOKEN="",
            CAGELEDGER_GITEA_API_URL="",
            DEEPSEEK_API_KEY="",
        )
        from server_app import config

        config.WEB_DIST_PATH = public
        if config.frontend_root() != public or config.DB_PATH.parent != Path(data):
            raise RuntimeError("Isolation check failed")
        import server

        server.main()


if __name__ == "__main__":
    main()
