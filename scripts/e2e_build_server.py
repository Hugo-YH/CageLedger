"""Serve the checked application and documentation over the real HTTP stack in an isolated test database."""

import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from release_runtime import ROOT, require


def main():
    require(os.environ.get("CAGELEDGER_EPHEMERAL_DB") == "1", "Managed browser isolation required")
    port = int(os.environ["CAGELEDGER_E2E_PORT"])
    require(1024 <= port <= 65535, "Invalid browser server port")
    public = ROOT / "web-dist"
    require((public / "index.html").is_file() and (public / "docs/index.html").is_file(), "Missing checked build")
    require(public.resolve() == public, "Unexpected browser build path")
    with TemporaryDirectory(prefix="cageledger-e2e-") as data:
        os.environ.update(
            CAGELEDGER_HOST="127.0.0.1",
            CAGELEDGER_PORT=str(port),
            CAGELEDGER_ENV="test",
            CAGELEDGER_DEV_ASSETS="0",
            CAGELEDGER_DATA_ROOT=data,
            CAGELEDGER_DB=str(Path(data) / "cageledger.sqlite"),
            CAGELEDGER_ADMIN_USERNAME="admin",
            CAGELEDGER_ADMIN_PASSWORD="admin123",
            CAGELEDGER_UPDATE_CHECK_ENABLED="false",
            CAGELEDGER_REPOSITORY_URL="http://127.0.0.1:1/test/feedback",
            CAGELEDGER_FEEDBACK_REPOSITORY_ID="",
            CAGELEDGER_GITEA_API_URL="",
            CAGELEDGER_GITEA_TOKEN="",
            DEEPSEEK_API_KEY="",
        )
        sys.path.insert(0, str(ROOT))
        from server_app import config

        require(config.frontend_root() == public and config.DB_PATH.parent == Path(data), "Browser isolation failed")
        import server

        server.main()


if __name__ == "__main__":
    main()
