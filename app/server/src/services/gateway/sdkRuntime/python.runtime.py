# The part of Silo's Python SDK that is not generated (Developer Mode, DM7, ENG-728): signing in, tokens refreshed with
# rotation, retries that honour Retry-After, idempotency keys, paging and errors by code. The standard library only
# (urllib, json, threading, http.server); Python 3.9 or later. The generator (services/gateway/sdkPython.service.ts)
# writes it as silo/_runtime.py beside the generated models and client.
#
# The lines marked @generated are replaced when an SDK is made, with its Silo's address and its version.

import base64
import hashlib
import json
import random
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Dict, Iterator, Mapping, Optional, Sequence, Union

SILO_URL = "http://localhost"  # @generated:url
SDK_VERSION = "0.0.0"  # @generated:version
OAUTH = {"token": "/api/v1/oauth/token", "revoke": "/api/v1/oauth/revoke", "device": "/api/v1/oauth/device_authorization", "authorise": "/oauth/authorize/"}  # @generated:oauth

__all__ = [
    "SILO_URL", "SDK_VERSION", "SiloError", "is_silo_error", "Tokens", "ClientCredentials", "RefreshCredentials", "AccessToken",
    "Credentials", "SiloClient", "SignedIn", "DevicePrompt", "sign_in_with_device", "start_authorisation", "finish_authorisation",
    "sign_in_with_browser", "new_idempotency_key",
]

_CATEGORIES = {400: "validation", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict", 422: "bounds",
               429: "rate_limited", 503: "unavailable", 504: "timeout"}


class SiloError(Exception):
    """What Silo refused or could not do: the code names it (every code is in error_codes())."""

    def __init__(self, status: int, body: Mapping[str, Any], correlation_id: Optional[str] = None):
        self.status = status
        self.message = str(body.get("message") or "Silo answered %d" % status)
        self.category = str(body.get("category") or _CATEGORIES.get(status, "internal" if status >= 500 else "validation"))
        self.code = str(body.get("code") or body.get("category") or "http.%d" % status)
        retryable = body.get("retryable")
        self.retryable = bool(retryable) if retryable is not None else status in (429, 503)
        self.retry_after_seconds = body.get("retryAfterSeconds")
        self.details = body.get("details")
        self.issues = body.get("issues")
        self.correlation_id = correlation_id
        super().__init__("%s: %s" % (self.code, self.message))


def is_silo_error(error: BaseException, code: Optional[str] = None) -> bool:
    """Whether an error is Silo's, and with this code."""
    return isinstance(error, SiloError) and (code is None or error.code == code)


@dataclass
class Tokens:
    """An access token and, for a person's sign-in, the refresh token that replaces itself each time it is used."""
    access_token: str
    expires_at: float  # seconds since 1970
    refresh_token: Optional[str] = None
    scope: Optional[str] = None


@dataclass
class ClientCredentials:
    """A developer credential's or an API client's id and secret, with the scopes to ask for."""
    client_id: str
    client_secret: str
    scopes: Sequence[str] = ()


@dataclass
class RefreshCredentials:
    """A person's sign-in from sign_in_with_browser or sign_in_with_device."""
    refresh_token: str
    client_id: str
    client_secret: Optional[str] = None
    access_token: Optional[str] = None
    expires_at: Optional[float] = None


@dataclass
class AccessToken:
    """An access token you already hold (it is not renewed)."""
    access_token: str


Credentials = Union[ClientCredentials, RefreshCredentials, AccessToken]


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def new_idempotency_key() -> str:
    """A new idempotency key."""
    return _b64url(secrets.token_bytes(24))


def _retry_after(header: Optional[str]) -> Optional[float]:
    if header is None or header.strip() == "":
        return None
    try:
        return max(0.0, float(header))
    except ValueError:
        pass
    try:
        return max(0.0, parsedate_to_datetime(header).timestamp() - time.time())
    except (TypeError, ValueError):
        return None


def _backoff(attempt: int) -> float:
    return min(30.0, 0.5 * (2 ** attempt)) * (0.75 + random.random() / 2)


def _user_agent(given: Optional[str]) -> str:
    return given or "silo-sdk-python/%s" % SDK_VERSION


def _send(request: urllib.request.Request, timeout: float):
    """(status, headers, body): an answer of any status, as it came."""
    try:
        with urllib.request.urlopen(request, timeout=timeout) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as answered:
        with answered:
            return answered.code, answered.headers, answered.read()


def _token_request(url: str, fields: Dict[str, str], client_id: str, client_secret: Optional[str], user_agent: str, timeout: float = 60) -> Tokens:
    headers = {"content-type": "application/x-www-form-urlencoded", "accept": "application/json", "user-agent": user_agent}
    form = dict(fields)
    if client_secret is not None:
        pair = "%s:%s" % (urllib.parse.quote(client_id, safe=""), urllib.parse.quote(client_secret, safe=""))
        headers["authorization"] = "Basic " + base64.b64encode(pair.encode("utf-8")).decode("ascii")
    else:
        form["client_id"] = client_id
    request = urllib.request.Request(url.rstrip("/") + OAUTH["token"], data=urllib.parse.urlencode(form).encode("ascii"), headers=headers, method="POST")
    status, answer_headers, raw = _send(request, timeout)
    body = json.loads(raw.decode("utf-8")) if raw else {}
    if status >= 300 or "access_token" not in body:
        raise SiloError(status, {"code": "oauth.%s" % body.get("error", "server_error"), "message": body.get("error_description", "the token was refused (%d)" % status),
                                 "retryAfterSeconds": _retry_after(answer_headers.get("retry-after"))}, answer_headers.get("x-correlation-id"))
    return Tokens(access_token=body["access_token"], expires_at=time.time() + float(body.get("expires_in", 900)),
                  refresh_token=body.get("refresh_token"), scope=body.get("scope"))


class SiloClient:
    """The client's transport: every generated method is a call to _request()."""

    def __init__(self, credentials: Credentials, *, url: Optional[str] = None, on_tokens: Optional[Callable[[Tokens], None]] = None,
                 max_retries: int = 3, max_retry_wait_seconds: float = 60, timeout_seconds: float = 60, user_agent: Optional[str] = None):
        self.url = (url or SILO_URL).rstrip("/")
        self._credentials = credentials
        self._on_tokens = on_tokens
        self._max_retries = max_retries
        self._max_wait = max_retry_wait_seconds
        self._timeout = timeout_seconds
        self._user_agent = _user_agent(user_agent)
        self._lock = threading.Lock()
        self._tokens: Optional[Tokens] = None
        if isinstance(credentials, RefreshCredentials) and credentials.access_token is not None:
            self._tokens = Tokens(credentials.access_token, credentials.expires_at or 0, credentials.refresh_token)

    @property
    def tokens(self) -> Optional[Tokens]:
        """The tokens the client holds now, to keep between runs."""
        return self._tokens

    def access_token(self, fresh: bool = False) -> str:
        """An access token: the one held while it has more than a minute left, otherwise a new one (one at a time)."""
        c = self._credentials
        if isinstance(c, AccessToken):
            return c.access_token
        with self._lock:
            held = self._tokens
            if not fresh and held is not None and time.time() < held.expires_at - 60:
                return held.access_token
            if isinstance(c, RefreshCredentials):
                refresh = (held.refresh_token if held is not None and held.refresh_token else None) or c.refresh_token
                tokens = _token_request(self.url, {"grant_type": "refresh_token", "refresh_token": refresh}, c.client_id, c.client_secret, self._user_agent, self._timeout)
                tokens.refresh_token = tokens.refresh_token or refresh
            else:
                fields = {"grant_type": "client_credentials"}
                if c.scopes:
                    fields["scope"] = " ".join(c.scopes)
                tokens = _token_request(self.url, fields, c.client_id, c.client_secret, self._user_agent, self._timeout)
            self._tokens = tokens
        if self._on_tokens is not None:
            self._on_tokens(tokens)
        return tokens.access_token

    def sign_out(self) -> None:
        """Ends a person's sign-in: its refresh token and every session from it (RFC 7009)."""
        c = self._credentials
        if not isinstance(c, RefreshCredentials):
            return
        token = (self._tokens.refresh_token if self._tokens is not None else None) or c.refresh_token
        headers = {"content-type": "application/x-www-form-urlencoded", "user-agent": self._user_agent}
        form = {"token": token, "token_type_hint": "refresh_token"}
        if c.client_secret is not None:
            pair = "%s:%s" % (urllib.parse.quote(c.client_id, safe=""), urllib.parse.quote(c.client_secret, safe=""))
            headers["authorization"] = "Basic " + base64.b64encode(pair.encode("utf-8")).decode("ascii")
        else:
            form["client_id"] = c.client_id
        _send(urllib.request.Request(self.url + OAUTH["revoke"], data=urllib.parse.urlencode(form).encode("ascii"), headers=headers, method="POST"), self._timeout)
        self._tokens = None

    def _request(self, op: Mapping[str, Any], params: Optional[Mapping[str, Any]], body: Any = None, *, idempotency_key: Optional[str] = None,
                 headers: Optional[Mapping[str, str]] = None) -> Any:
        values = {k: v for k, v in (params or {}).items() if v is not None}
        path = op["path"]
        for name in [part[1:-1] for part in path.split("/") if part.startswith("{") and part.endswith("}")]:
            if name not in values:
                raise TypeError("%s: %s is needed" % (op["name"], name))
            path = path.replace("{%s}" % name, urllib.parse.quote(str(values.pop(name)), safe=""))
        query = urllib.parse.urlencode({k: ("true" if v is True else "false" if v is False else str(v)) for k, v in values.items()})
        url = self.url + path + ("?" + query if query else "")
        key = (idempotency_key or new_idempotency_key()) if op["keyed"] else None
        safe = op["method"] == "GET" or key is not None
        data = None if body is None else json.dumps(body).encode("utf-8")
        refreshed = False
        attempt = 0
        while True:
            sent = {"accept": "application/json", "user-agent": self._user_agent}
            sent.update(headers or {})
            if data is not None:
                sent["content-type"] = "application/json"
            if key is not None:
                sent["idempotency-key"] = key
            if op["signed_in"]:
                sent["authorization"] = "Bearer " + self.access_token()
            try:
                status, answer_headers, raw = _send(urllib.request.Request(url, data=data, headers=sent, method=op["method"]), self._timeout)
            except (urllib.error.URLError, OSError) as failed:
                if safe and attempt < self._max_retries:
                    time.sleep(_backoff(attempt))
                    attempt += 1
                    continue
                raise SiloError(0, {"code": "sdk.unreachable", "category": "source_unreachable", "message": "%s: Silo could not be reached (%s)" % (op["name"], failed)})
            text = raw.decode("utf-8") if raw else ""
            if 200 <= status < 300:
                if text == "":
                    return None
                return json.loads(text) if "json" in (answer_headers.get("content-type") or "") else text
            try:
                error = (json.loads(text) or {}).get("error") or {}
            except ValueError:
                error = {"message": text[:300]}
            refusal = SiloError(status, error, answer_headers.get("x-correlation-id"))
            if status == 401 and op["signed_in"] and not refreshed and not isinstance(self._credentials, AccessToken):
                refreshed = True
                self.access_token(fresh=True)
                continue
            if status in (429, 503) and refusal.retryable and attempt < self._max_retries:
                wait = _retry_after(answer_headers.get("retry-after"))
                if wait is None:
                    wait = refusal.retry_after_seconds if refusal.retry_after_seconds is not None else _backoff(attempt)
                if wait <= self._max_wait:
                    time.sleep(wait)
                    attempt += 1
                    continue
            raise refusal

    def _pages(self, op: Mapping[str, Any], params: Optional[Mapping[str, Any]]) -> Iterator[Any]:
        paging = op.get("paging")
        if not paging:
            raise TypeError("%s does not page" % op["name"])
        query = dict(params or {})
        previous = None
        while True:
            page = self._request(op, query)
            yield page
            following = page.get(paging["next"]) if isinstance(page, dict) else None
            marker = json.dumps(following, sort_keys=True)
            if following is None or marker == previous:
                return
            previous = marker
            if paging["into"] == "query":
                query.update(following)
            else:
                query[paging["into"]] = following

    def mcp(self, message: Any) -> Any:
        """One MCP message to Silo's MCP server, as it is (JSON-RPC): the reply, or None for a notification."""
        return self._request({"name": "mcp", "method": "POST", "path": "/api/mcp", "keyed": False, "signed_in": True}, None, message,
                             headers={"accept": "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25"})


@dataclass
class SignedIn:
    """A person's sign-in, ready for Silo(credentials), and the tokens it began with."""
    credentials: RefreshCredentials
    tokens: Tokens


def _signed_in(tokens: Tokens, client_id: str, client_secret: Optional[str]) -> SignedIn:
    if not tokens.refresh_token:
        raise SiloError(400, {"code": "oauth.invalid_grant", "message": "the sign-in gave no refresh token"})
    return SignedIn(RefreshCredentials(tokens.refresh_token, client_id, client_secret, tokens.access_token, tokens.expires_at), tokens)


@dataclass
class DevicePrompt:
    """What to show the person for device sign-in: the code and where to enter it."""
    user_code: str
    verification_uri: str
    expires_in_seconds: int
    verification_uri_complete: Optional[str] = None


def sign_in_with_device(client_id: str, *, show: Callable[[DevicePrompt], None], client_secret: Optional[str] = None, scopes: Sequence[str] = (),
                        url: Optional[str] = None, user_agent: Optional[str] = None) -> SignedIn:
    """Device sign-in (RFC 8628): show() is given a code and the page to enter it on; this waits until it is allowed or refused."""
    base = (url or SILO_URL).rstrip("/")
    agent = _user_agent(user_agent)
    form = {"client_id": client_id}
    if scopes:
        form["scope"] = " ".join(scopes)
    status, _, raw = _send(urllib.request.Request(base + OAUTH["device"], data=urllib.parse.urlencode(form).encode("ascii"),
                                                  headers={"content-type": "application/x-www-form-urlencoded", "user-agent": agent}, method="POST"), 60)
    started = json.loads(raw.decode("utf-8")) if raw else {}
    if status >= 300 or "device_code" not in started:
        raise SiloError(status, {"code": "oauth.%s" % started.get("error", "server_error"), "message": started.get("error_description", "device sign-in was refused")})
    show(DevicePrompt(started["user_code"], started["verification_uri"], int(started["expires_in"]), started.get("verification_uri_complete")))
    interval = float(started.get("interval", 5))
    ends = time.time() + float(started["expires_in"])
    while time.time() < ends:
        time.sleep(interval)
        try:
            tokens = _token_request(base, {"grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": started["device_code"]}, client_id, client_secret, agent)
            return _signed_in(tokens, client_id, client_secret)
        except SiloError as refused:
            if refused.code == "oauth.authorization_pending":
                continue
            if refused.code == "oauth.slow_down":
                interval += 5
                continue
            raise
    raise SiloError(400, {"code": "oauth.expired_token", "message": "the code expired before it was entered"})


def start_authorisation(client_id: str, redirect_uri: str, *, scopes: Sequence[str] = (), url: Optional[str] = None) -> Dict[str, str]:
    """An authorisation request with PKCE (S256), for a tool that handles its own redirect: its url, verifier and state."""
    verifier = _b64url(secrets.token_bytes(32))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    state = _b64url(secrets.token_bytes(16))
    query = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri, "code_challenge": challenge,
             "code_challenge_method": "S256", "state": state}
    if scopes:
        query["scope"] = " ".join(scopes)
    return {"url": (url or SILO_URL).rstrip("/") + OAUTH["authorise"] + "?" + urllib.parse.urlencode(query), "verifier": verifier, "state": state}


def finish_authorisation(client_id: str, redirect_uri: str, code: str, verifier: str, *, client_secret: Optional[str] = None,
                         url: Optional[str] = None, user_agent: Optional[str] = None) -> SignedIn:
    """Redeems the code from the redirect with the verifier start_authorisation made."""
    tokens = _token_request(url or SILO_URL, {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri, "code_verifier": verifier},
                            client_id, client_secret, _user_agent(user_agent))
    return _signed_in(tokens, client_id, client_secret)


def sign_in_with_browser(client_id: str, *, open: Optional[Callable[[str], Any]] = None, client_secret: Optional[str] = None, scopes: Sequence[str] = (),
                         url: Optional[str] = None, port: int = 0, redirect_path: str = "/callback", timeout_seconds: float = 300,
                         user_agent: Optional[str] = None) -> SignedIn:
    """Sign-in in the person's browser with PKCE: a redirect to this machine (http://127.0.0.1:<port><path>), open() given the page."""
    import http.server
    import webbrowser

    answer: Dict[str, Optional[str]] = {}
    arrived = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 (the standard library's name)
            at = urllib.parse.urlparse(self.path)
            if at.path != redirect_path:
                self.send_response(404)
                self.end_headers()
                return
            got = urllib.parse.parse_qs(at.query)
            for name in ("code", "state", "error"):
                answer[name] = (got.get(name) or [None])[0]
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"<p>Signed in to Silo. You can close this tab.</p>" if answer.get("error") is None else b"<p>Sign-in to Silo was not completed.</p>")
            arrived.set()

        def log_message(self, *args: Any) -> None:
            return

    server = http.server.HTTPServer(("127.0.0.1", port), Handler)
    serving = threading.Thread(target=server.serve_forever, daemon=True)
    serving.start()
    try:
        redirect_uri = "http://127.0.0.1:%d%s" % (server.server_address[1], redirect_path)
        request = start_authorisation(client_id, redirect_uri, scopes=scopes, url=url)
        (open or webbrowser.open)(request["url"])
        if not arrived.wait(timeout_seconds) or answer.get("error") is not None or not answer.get("code"):
            raise SiloError(400, {"code": "oauth.%s" % (answer.get("error") or "invalid_request"), "message": "the sign-in was not completed"})
        if answer.get("state") != request["state"]:
            raise SiloError(400, {"code": "oauth.invalid_request", "message": "the sign-in came back with another state"})
        return finish_authorisation(client_id, redirect_uri, answer["code"] or "", request["verifier"], client_secret=client_secret, url=url, user_agent=user_agent)
    finally:
        server.shutdown()
        server.server_close()
