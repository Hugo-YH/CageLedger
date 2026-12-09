"""Bounded Gitea API client sharing update-check configuration. Never logs credentials."""

import errno
import json
import re
import socket
import ssl
from collections import OrderedDict
from http.client import HTTPSConnection
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlparse
from urllib.request import HTTPSHandler, Request, build_opener
from uuid import uuid4

from server_app.shared.gitea import NoRedirect, parse_gitea_repository_url


def repository_identity(repository, repository_id=""):
    return (repository_id or repository).rstrip("/").removesuffix(".git")


def repository_settings(repository, repository_id, *, api_url=""):
    target = parse_gitea_repository_url(repository, api_url=api_url)
    identity = target
    if repository_id:
        identity = parse_gitea_repository_url(repository_id, config_name="CAGELEDGER_FEEDBACK_REPOSITORY_ID")
        if (identity["owner"], identity["repo"]) != (target["owner"], target["repo"]):
            raise ValueError("CAGELEDGER_FEEDBACK_REPOSITORY_ID 的所有者和仓库名须与当前仓库一致")
    return target, identity["baseUrl"]


def safe_etag(value):
    return (
        value
        if isinstance(value, str) and len(value) <= 512 and re.fullmatch(r'(?:W/)?"[\x21\x23-\x7e]*"', value)
        else ""
    )


AUTH_ERROR = "Gitea 凭据或工单权限不足；需 read:repository、write:issue 及仓库访问权限"
REPOSITORY_INVALID = "共享仓库地址无效，请管理员检查配置"
REPOSITORY_CHANGED = "共享仓库地址已变更，历史反馈暂停同步；不会向新仓库重复建单"
CONFIGURATION_ERRORS = (REPOSITORY_INVALID, REPOSITORY_CHANGED, AUTH_ERROR)


class RemoteError(Exception):
    def __init__(self, message, *, permanent=False, uncertain=False, http_status=None, category=""):
        super().__init__(message)
        self.permanent = permanent
        self.uncertain = uncertain
        self.http_status = http_status
        self.category = category


class ConnectionSetupError(OSError):
    """The HTTPS connection failed before any API request bytes were sent."""

    def __init__(self, reason):
        self.certificate_error = isinstance(reason, ssl.SSLCertVerificationError)
        self.timed_out = isinstance(reason, TimeoutError)
        super().__init__("HTTPS connection setup failed")


class TrackedHTTPSConnection(HTTPSConnection):
    def connect(self):
        try:
            super().connect()
        except OSError as exc:
            self.close()
            raise ConnectionSetupError(exc) from None


class TrackedHTTPSHandler(HTTPSHandler):
    def https_open(self, request):
        return self.do_open(TrackedHTTPSConnection, request, context=self._context)


class Client:
    def __init__(self, repository, token, *, api_url="", repository_id="", get_attempts=3):
        target, identity_origin = repository_settings(repository, repository_id, api_url=api_url)
        owner, name = target["owner"], target["repo"]
        self.repository = repository_identity(repository, repository_id)
        self.repository_url = repository_identity(repository)
        self.base = target["apiBaseUrl"]
        self.attachment_origins = {self.base, target["baseUrl"], identity_origin}
        self.api = f"{self.base}/api/v1/repos/{quote(owner, safe='')}/{quote(name, safe='')}"
        self.token = token
        self.auth_blocked = False
        self.get_attempts = get_attempts
        self.opener = build_opener(NoRedirect(), TrackedHTTPSHandler())
        self._reads = OrderedDict()
        self._read_bytes = 0
        self._response_etag = ""

    def remember(self, path, payload):
        prior = self._reads.pop(path, None)
        if prior:
            self._read_bytes -= len(prior[0])
        if self._response_etag:
            self._reads[path] = (payload, self._response_etag)
            self._read_bytes += len(payload)
        while len(self._reads) > 128 or self._read_bytes > 8 * 1024 * 1024:
            _, entry = self._reads.popitem(last=False)
            self._read_bytes -= len(entry[0])

    def read_response(self, request, limit):
        # GETs are safe to repeat. A write is repeated only when connection setup
        # failed before sending its headers/body; response timeouts remain uncertain.
        self._response_etag = ""
        # urllib's ProxyHandler mutates Request host/scheme while opening it.
        # Each bounded retry must begin from the original destination/headers.
        original = (request.full_url, request.data, dict(request.header_items()), request.get_method())
        attempts = self.get_attempts if original[3] == "GET" else 3
        for attempt in range(attempts):
            try:
                current = Request(original[0], data=original[1], headers=original[2], method=original[3])
                with self.opener.open(current, timeout=10) as response:
                    self._response_etag = safe_etag(getattr(response, "headers", {}).get("ETag", ""))
                    return response.read(limit + 1)
            except HTTPError:
                raise
            except (URLError, TimeoutError, OSError) as exc:
                reason = exc.reason if isinstance(exc, URLError) else exc
                certificate_error = isinstance(reason, ssl.SSLCertVerificationError) or (
                    isinstance(reason, ConnectionSetupError) and reason.certificate_error
                )
                retryable = request.get_method() == "GET" or isinstance(reason, ConnectionSetupError)
                if attempt + 1 == attempts or not retryable or certificate_error:
                    raise

    def request(self, method, path, body=None, *, raw=None, content_type="application/json", binary=False):
        headers = {"Accept": "application/json", "Authorization": "token " + self.token}
        cached = self._reads.get(path) if method == "GET" and body is None and raw is None and not binary else None
        if cached:
            headers["If-None-Match"] = cached[1]
            self._reads.move_to_end(path)
        if method != "GET":
            self._reads.clear()
            self._read_bytes = 0
        data = raw if raw is not None else json.dumps(body).encode() if body is not None else None
        if data is not None:
            headers["Content-Type"] = content_type
        request = Request(self.api + path, data=data, headers=headers, method=method)
        try:
            limit = 10 * 1024 * 1024 if binary else 4 * 1024 * 1024
            payload = self.read_response(request, limit)
            if len(payload) > limit:
                raise RemoteError("Gitea 响应过大，请管理员检查", permanent=True)
            value = payload if binary else json.loads(payload or b"{}")
            if method == "GET" and body is None and raw is None and not binary:
                self.remember(path, payload)
            return value
        except HTTPError as exc:
            exc.close()
            if exc.code == 304:
                if cached:
                    return json.loads(cached[0] or b"{}")
                raise RemoteError("Gitea 返回无对应缓存的未变化响应，请重试", permanent=True) from None
            if exc.code in (401, 403):
                self._reads.clear()
                self._read_bytes = 0
                self.auth_blocked = True
                raise RemoteError(AUTH_ERROR, permanent=True, http_status=exc.code, category="remote_http") from None
            if 300 <= exc.code < 400:
                raise RemoteError("Gitea 地址发生重定向，请检查共享仓库地址", permanent=True) from None
            if exc.code in (400, 404, 422):
                raise RemoteError(
                    "Gitea 工单或附件不可访问，请检查仓库、工单及权限", permanent=True, http_status=exc.code
                ) from None
            raise RemoteError(
                "Gitea 服务暂不可用",
                uncertain=method == "POST" and exc.code >= 500,
                http_status=exc.code,
                category="remote_http",
            ) from None
        except (URLError, TimeoutError, OSError) as exc:
            reason = exc.reason if isinstance(exc, URLError) else exc
            not_connected = isinstance(
                reason, ConnectionSetupError | ConnectionRefusedError | socket.gaierror | ssl.SSLCertVerificationError
            ) or getattr(reason, "errno", None) in {errno.ENETUNREACH, errno.EHOSTUNREACH}
            category = "network"
            if isinstance(reason, TimeoutError):
                category = "network_timeout"
            elif isinstance(reason, ConnectionSetupError) and reason.timed_out:
                category = "connection_timeout"
            raise RemoteError(
                "Gitea 连接失败，反馈已留档", uncertain=method == "POST" and not not_connected, category=category
            ) from None
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise RemoteError("Gitea 响应无效，请管理员检查", uncertain=method == "POST") from None

    def pages(self, path):
        result = []
        for page in range(1, 201):
            separator = "&" if "?" in path else "?"
            items = self.request("GET", f"{path}{separator}limit=50&page={page}")
            if not isinstance(items, list):
                raise RemoteError("Gitea 列表响应无效", permanent=True)
            result.extend(items)
            if len(items) < 50:
                return result
        raise RemoteError("Gitea 列表超过安全分页范围，请管理员检查", permanent=True)

    def upload(self, path, filename, content, mime):
        boundary = "cageledger" + uuid4().hex
        envelope = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="attachment"; filename="{filename}"\r\n'
            f"Content-Type: {mime}\r\n\r\n"
        ).encode()
        return self.request(
            "POST",
            path,
            raw=envelope + content + f"\r\n--{boundary}--\r\n".encode(),
            content_type="multipart/form-data; boundary=" + boundary,
        )

    def download_asset(self, value):
        return self.download_asset_version(value)[0]

    def download_asset_version(self, value, *, validator="", cached=None):
        # Gitea can advertise its public origin even when reached through the configured API origin.
        url = urlparse(value)
        origin = f"{url.scheme}://{url.netloc}"
        prefix = "/attachments/"
        if origin not in self.attachment_origins or not url.path.startswith(prefix) or url.query or url.fragment:
            raise RemoteError("远端附件地址不受信任", permanent=True)
        suffix = url.path.removeprefix(prefix)
        if not suffix or "/" in suffix or ".." in suffix:
            raise RemoteError("远端附件地址不受信任", permanent=True)
        try:
            validator = safe_etag(validator) if cached is not None else ""
            headers = {"Authorization": "token " + self.token}
            if validator:
                headers["If-None-Match"] = validator
            request = Request(self.base + url.path, headers=headers)
            content = self.read_response(request, 10 * 1024 * 1024)
            if len(content) > 10 * 1024 * 1024:
                raise RemoteError("远端截图超过 10MiB", permanent=True)
            return content, self._response_etag
        except HTTPError as exc:
            exc.close()
            if exc.code == 304 and validator:
                return cached, validator
            raise RemoteError("远端截图下载失败，请稍后重试") from None
        except (URLError, TimeoutError, OSError):
            raise RemoteError("远端截图下载失败，请稍后重试") from None
