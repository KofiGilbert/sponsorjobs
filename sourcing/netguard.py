"""Fetch a URL taken from a page or an e-mail only when it points at the public internet.

Two checks, used together:

  * ``url_ok`` reads the URL itself: http(s) only, no user:password part, and a host that is
    either a normal dotted DNS name or a canonical IP literal that is public. Short, decimal,
    octal and hex IPv4 forms (``127.1``, ``2130706433``, ``0x7f.0.0.1``) are refused, as are
    ``localhost`` and the local-only suffixes.
  * ``public_opener`` builds a urllib opener whose every connection (the first one and each
    redirect hop) resolves the host once, refuses it when any address is not public
    (loopback, private, link-local, reserved, multicast, unspecified, shared), and connects to
    the address it checked. System proxies are not used for these fetches, so the address
    checked is the address reached.
"""

from __future__ import annotations

import http.client
import ipaddress
import re
import socket
import urllib.request
from urllib.parse import urlsplit

_LOCAL_SUFFIXES = (".local", ".localhost", ".internal", ".lan", ".home.arpa", ".localdomain")
_LABEL_RE = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")


def ip_public(ip) -> bool:
    """True for an address on the public internet."""
    if isinstance(ip, str):
        try:
            ip = ipaddress.ip_address(ip.split("%", 1)[0])
        except ValueError:
            return False
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return bool(ip.is_global) and not ip.is_multicast


def host_ok(host: str) -> bool:
    """A host name or IP literal that may be fetched, judged from its text alone."""
    host = str(host or "").strip().lower().rstrip(".")
    if not host or host == "localhost" or host.endswith(_LOCAL_SUFFIXES):
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None
    if ip is not None:
        # urlsplit drops the brackets of an IPv6 literal; an IPv4 literal must be dotted-quad.
        return ip_public(ip)
    if len(host) > 253:
        return False
    labels = host.split(".")
    if len(labels) < 2 or not all(_LABEL_RE.match(x) for x in labels):
        return False
    # A last label of digits (or a hex number) is an odd IPv4 form, never a real top-level domain.
    tld = labels[-1]
    if tld.isdigit() or re.fullmatch(r"0x[0-9a-f]*", tld):
        return False
    return True


def url_ok(url: str) -> bool:
    """A public http(s) URL, judged from its text alone (no DNS)."""
    try:
        p = urlsplit(str(url or "").strip())
        host = p.hostname
        p.port                                   # noqa: B018 - raises on a bad port
    except ValueError:
        return False
    if p.scheme not in ("http", "https") or not host or "@" in p.netloc or "\\" in str(url):
        return False
    return host_ok(host)


def _public_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None,
                       *args, **kwargs):
    """socket.create_connection that resolves once, refuses any non-public address, and
    connects to the address it checked."""
    host, port = address
    if not host_ok(host):
        raise OSError(f"refused: {host} is not a public host")
    infos = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)
    if not infos or not all(ip_public(info[4][0]) for info in infos):
        raise OSError(f"refused: {host} does not resolve to a public address")
    last: OSError | None = None
    for family, socktype, proto, _canon, sockaddr in infos:
        sock = socket.socket(family, socktype, proto)
        try:
            if timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                sock.settimeout(timeout)
            if source_address:
                sock.bind(source_address)
            sock.connect(sockaddr)
            return sock
        except OSError as exc:
            last = exc
            sock.close()
    raise last or OSError(f"could not connect to {host}")


class _PublicHTTPConnection(http.client.HTTPConnection):
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self._create_connection = _public_connection


class _PublicHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self._create_connection = _public_connection


class _PublicHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_PublicHTTPConnection, req)


class _PublicHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_PublicHTTPSConnection, req, context=self._context)


class _PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not url_ok(newurl):
            raise OSError("refused: the redirect does not go to a public address")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def public_opener(*handlers) -> urllib.request.OpenerDirector:
    """A urllib opener that only ever connects to public addresses (see the module doc)."""
    if not any(isinstance(h, urllib.request.HTTPRedirectHandler)
               or (isinstance(h, type) and issubclass(h, urllib.request.HTTPRedirectHandler)) for h in handlers):
        handlers = (_PublicRedirect, *handlers)
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _PublicHTTPHandler,
                                       _PublicHTTPSHandler, *handlers)


def open_public(req: urllib.request.Request, timeout: float = 10):
    """``urlopen`` for an address the app did not write itself: public addresses only, the first
    one and every redirect."""
    if not url_ok(req.full_url):
        raise OSError("refused: not a public address")
    return public_opener().open(req, timeout=timeout)
