#!/usr/bin/env bash
# Confirm a running Cardhub web container serves the SPA.
#
# Optional:
#   WEB_BASE_URL    default http://127.0.0.1:8080
#   WEB_CONTAINER   container name; its logs are printed when a check fails
#   BOOT_TIMEOUT    seconds to wait for GET / to return 200 (default 60)
#
# GET / and the first hashed /assets/ URL in that HTML must return 200
# via curl -fsS. The asset response must not be the SPA HTML fallback.
# GET / must carry the API preconnect Link, a Content-Security-Policy,
# and Cache-Control: no-cache. The hashed asset must be immutable and
# must not have a Link header (only location / includes the preconnect).
# Every inline <script> in GET / must have its sha256 in the CSP script-src,
# and script-src must not allow 'unsafe-inline' (CH-255 A early-start). The
# <meta name="cardhub-trpc-url"> in GET / must equal TRPC_URL in /config.js.
# GET /config.js must be 200, Cache-Control: no-store, and must not have
# a Link header (the preconnect include is only on location /).
# GET <hashed-asset>.map must be 404. When WEB_CONTAINER is set, the
# image must not contain any *.map files under the nginx html root.

set -euo pipefail

WEB_BASE_URL="${WEB_BASE_URL:-http://127.0.0.1:8080}"
BOOT_TIMEOUT="${BOOT_TIMEOUT:-60}"

if ! [[ "$BOOT_TIMEOUT" =~ ^[1-9][0-9]*$ ]]; then
  echo "BOOT_TIMEOUT must be a positive integer" >&2
  exit 2
fi

tmpdir=$(mktemp -d)

cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ -n "${WEB_CONTAINER:-}" ]; then
    echo "--- ${WEB_CONTAINER} logs ---"
    if ! docker logs "$WEB_CONTAINER" >"${tmpdir}/container-logs.txt" 2>&1; then
      sudo docker logs "$WEB_CONTAINER" >"${tmpdir}/container-logs.txt" 2>&1 || true
    fi
    if [ -s "${tmpdir}/container-logs.txt" ]; then
      cat "${tmpdir}/container-logs.txt"
    fi
  fi
  rm -rf "$tmpdir"
  exit "$status"
}
trap cleanup EXIT

base="${WEB_BASE_URL%/}"
deadline=$((SECONDS + BOOT_TIMEOUT))
code=""

while true; do
  if code=$(curl -fsS -o "${tmpdir}/index.html" -w '%{http_code}' --max-time 2 \
    "${base}/" 2>"${tmpdir}/index.err"); then
    if [ "$code" = "200" ] && [ -s "${tmpdir}/index.html" ]; then
      break
    fi
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "Web / did not return 200 within ${BOOT_TIMEOUT}s (last HTTP status: ${code:-none})" >&2
    if [ -s "${tmpdir}/index.err" ]; then
      cat "${tmpdir}/index.err" >&2
    fi
    exit 1
  fi
  sleep 1
done

if ! code=$(curl -fsS -D "${tmpdir}/index.headers" -o "${tmpdir}/index.html" -w '%{http_code}' \
  --max-time 10 "${base}/" 2>"${tmpdir}/index.err"); then
  echo "GET / failed while reading response headers (last HTTP status: ${code:-none})" >&2
  if [ -s "${tmpdir}/index.err" ]; then
    cat "${tmpdir}/index.err" >&2
  fi
  exit 1
fi
if [ "$code" != "200" ]; then
  echo "GET / returned ${code} while reading response headers, expected 200" >&2
  exit 1
fi

python3 - "${tmpdir}/index.html" "${tmpdir}/asset.path" <<'PY'
import re
import sys

html = open(sys.argv[1], encoding="utf-8", errors="replace").read()
pattern = re.compile(
    # .map is not a published asset. nginx returns 404 for /assets/*.map,
    # so it must not be selected as the immutable hashed asset.
    r"/assets/[A-Za-z0-9._~-]+-[A-Za-z0-9_-]+\.(?:js|css|woff2|woff|ttf|eot|svg|png|jpg|jpeg|webp|gif)"
)
match = pattern.search(html)
if match is None:
    print("GET / returned 200 but the HTML has no hashed /assets/ URL", file=sys.stderr)
    sys.exit(1)
path = match.group(0)
if path.startswith("/assets/") and ".." not in path:
    open(sys.argv[2], "w", encoding="utf-8").write(path)
    print(path)
else:
    print(f"refusing asset path {path}", file=sys.stderr)
    sys.exit(1)
PY

asset=$(cat "${tmpdir}/asset.path")

if ! code=$(curl -fsS -D "${tmpdir}/asset.headers" -o "${tmpdir}/asset.body" -w '%{http_code}' \
  --max-time 10 "${base}${asset}" 2>"${tmpdir}/asset.err"); then
  echo "GET ${asset} failed (last HTTP status: ${code:-none})" >&2
  if [ -s "${tmpdir}/asset.err" ]; then
    cat "${tmpdir}/asset.err" >&2
  fi
  exit 1
fi
if [ "$code" != "200" ]; then
  echo "GET ${asset} returned ${code}, expected 200" >&2
  exit 1
fi


if ! code=$(curl -fsS -D "${tmpdir}/config.headers" -o "${tmpdir}/config.body" -w '%{http_code}' \
  --max-time 10 "${base}/config.js" 2>"${tmpdir}/config.err"); then
  echo "GET /config.js failed (last HTTP status: ${code:-none})" >&2
  if [ -s "${tmpdir}/config.err" ]; then
    cat "${tmpdir}/config.err" >&2
  fi
  exit 1
fi
if [ "$code" != "200" ]; then
  echo "GET /config.js returned ${code}, expected 200" >&2
  exit 1
fi

python3 - "${tmpdir}/index.html" "${tmpdir}/asset.body" "${tmpdir}/index.headers" \
  "${tmpdir}/asset.headers" "$asset" "${tmpdir}/config.headers" "${tmpdir}/config.body" <<'PY'
import base64
import hashlib
import pathlib
import re
import sys

index_path, asset_body_path, index_header_path, asset_header_path, asset_url, config_header_path, config_body_path = sys.argv[1:8]
index = pathlib.Path(index_path).read_bytes()
body = pathlib.Path(asset_body_path).read_bytes()
index_header_text = pathlib.Path(index_header_path).read_text(encoding="utf-8", errors="replace")
asset_header_text = pathlib.Path(asset_header_path).read_text(encoding="utf-8", errors="replace")
config_header_text = pathlib.Path(config_header_path).read_text(encoding="utf-8", errors="replace")
config_body = pathlib.Path(config_body_path).read_bytes()

errors = []


def parse_headers(text):
    headers = {}
    for raw in text.splitlines():
        line = raw.rstrip("\r")
        if line.upper().startswith("HTTP/"):
            headers.clear()
            continue
        if not line:
            continue
        name, sep, value = line.partition(":")
        if not sep:
            continue
        headers.setdefault(name.strip().lower(), []).append(value.strip())
    return headers


def first(headers, name):
    values = headers.get(name.lower(), [])
    return values[0] if values else ""


def joined(headers, name):
    return ", ".join(headers.get(name.lower(), []))


def has_cache_token(value, token):
    if not value:
        return False
    needle = token.lower()
    for part in value.split(","):
        name = part.split("=", 1)[0].strip().lower()
        if name == needle:
            return True
    return False


def content_type(headers):
    value = first(headers, "content-type")
    return value.split(";", 1)[0].strip().lower()


PRECONNECT_RE = re.compile(
    r"<(https?://[^>\s]+)>\s*;\s*rel\s*=\s*[\"']?preconnect[\"']?\s*;\s*crossorigin\b",
    re.I,
)
ORIGIN_RE = re.compile(r"^https?://[A-Za-z0-9.-]+(?::[0-9]{1,5})?$", re.I)
CSP_DIRECTIVE_RE = re.compile(r"(?:^|;)\s*([A-Za-z0-9-]+)\s+([^;]+)", re.I)


def csp_sources(csp, directive):
    sources = []
    for name, value in CSP_DIRECTIVE_RE.findall(csp):
        if name.lower() == directive.lower():
            sources.extend(value.split())
    return sources


index_headers = parse_headers(index_header_text)
asset_headers = parse_headers(asset_header_text)
config_headers = parse_headers(config_header_text)

if not body:
    errors.append(f"GET {asset_url} returned an empty body")
if body == index or body.lstrip().lower().startswith((b"<!doctype html", b"<html")):
    errors.append(f"GET {asset_url} returned the SPA document, not a static asset")
asset_ct = content_type(asset_headers)
if asset_ct in {"text/html", "application/xhtml+xml"}:
    errors.append(f"GET {asset_url} Content-Type is {asset_ct}")

link_values = index_headers.get("link", [])
link_origin = None
for value in link_values:
    match = PRECONNECT_RE.search(value)
    if match is None:
        continue
    origin = match.group(1)
    if ORIGIN_RE.fullmatch(origin):
        link_origin = origin
        break
if not link_values:
    errors.append(
        "GET / is missing the Link header "
        "(expected an API preconnect, e.g. Link: <https://api.example>; rel=preconnect; crossorigin)"
    )
elif link_origin is None:
    errors.append(
        "GET / Link header is not an API preconnect "
        f"(expected <scheme://host[:port]>; rel=preconnect; crossorigin), got: {joined(index_headers, 'link')}"
    )

csp = first(index_headers, "content-security-policy")
if not csp:
    errors.append("GET / is missing the Content-Security-Policy header")
else:
    for directive in ("default-src", "frame-ancestors", "script-src", "connect-src"):
        if not csp_sources(csp, directive):
            errors.append(
                f"GET / Content-Security-Policy is missing the {directive} directive: {csp}"
            )
    if link_origin and link_origin not in csp_sources(csp, "connect-src"):
        connect = " ".join(csp_sources(csp, "connect-src")) or "(none)"
        errors.append(
            f"GET / Link preconnect origin {link_origin} is not in "
            f"Content-Security-Policy connect-src ({connect})"
        )

# CH-255 A: the inline early-start script runs only if CSP lists its hash.
SCRIPT_RE = re.compile(r"<script\b([^>]*)>([\s\S]*?)</script\s*>", re.I)
html_text = index.decode("utf-8", errors="replace")
script_src = csp_sources(csp, "script-src") if csp else []
if any(source.lower() == "'unsafe-inline'" for source in script_src):
    errors.append("GET / Content-Security-Policy script-src must not allow 'unsafe-inline'")
inline_hashes = []
for attrs, text in SCRIPT_RE.findall(html_text):
    if re.search(r"\bsrc\s*=", attrs, re.I):
        continue
    digest = base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii")
    source = f"'sha256-{digest}'"
    inline_hashes.append(source)
    if csp and source not in script_src:
        errors.append(
            f"GET / inline <script> hash {source} is not in Content-Security-Policy "
            f"script-src ({' '.join(script_src) or '(none)'})"
        )

meta_match = re.search(r'<meta name="cardhub-trpc-url" content="([^"]*)"', html_text)
config_trpc = re.search(rb'TRPC_URL: "([^"]*)"', config_body)
meta_trpc = meta_match.group(1) if meta_match else None
if meta_trpc is None:
    errors.append('GET / has no <meta name="cardhub-trpc-url"> for the inline early-start script')
elif config_trpc is None or meta_trpc != config_trpc.group(1).decode("utf-8", errors="replace"):
    shown = config_trpc.group(1).decode("utf-8", errors="replace") if config_trpc else "(missing)"
    errors.append(
        f"GET / cardhub-trpc-url meta ({meta_trpc or '(empty)'}) does not match /config.js TRPC_URL ({shown})"
    )

index_cc = first(index_headers, "cache-control")
if not has_cache_token(index_cc, "no-cache"):
    shown = index_cc or "(missing)"
    errors.append(f"GET / Cache-Control is {shown}, expected no-cache")

asset_cc = first(asset_headers, "cache-control")
if not has_cache_token(asset_cc, "immutable"):
    shown = asset_cc or "(missing)"
    errors.append(f"GET {asset_url} Cache-Control is {shown}, expected immutable")

if asset_headers.get("link"):
    errors.append(
        f"GET {asset_url} must not have a Link header, got: {joined(asset_headers, 'link')}"
    )

config_cc = first(config_headers, "cache-control")
if not has_cache_token(config_cc, "no-store"):
    shown = config_cc or "(missing)"
    errors.append(f"GET /config.js Cache-Control is {shown}, expected no-store")

if config_headers.get("link"):
    errors.append(
        f"GET /config.js must not have a Link header, got: {joined(config_headers, 'link')}"
    )

if not config_body:
    errors.append("GET /config.js returned an empty body")
if config_body.lstrip().lower().startswith((b"<!doctype html", b"<html")):
    errors.append("GET /config.js returned the SPA document, not the runtime config")

if errors:
    print("\n".join(errors), file=sys.stderr)
    sys.exit(1)

link_shown = next(
    (value for value in link_values if PRECONNECT_RE.search(value) and ORIGIN_RE.fullmatch(PRECONNECT_RE.search(value).group(1))),
    joined(index_headers, "link"),
)
print(f"web image checks passed / {asset_url}")
print(f"  GET / Link: {link_shown}")
print(f"  GET / Content-Security-Policy: {csp}")
print(f"  GET / Cache-Control: {index_cc}")
print(f"  GET / inline scripts in script-src: {len(inline_hashes)} ({' '.join(inline_hashes) or 'none'})")
print(f"  GET / cardhub-trpc-url meta: {meta_trpc}")
print(f"  GET {asset_url} Cache-Control: {asset_cc}")
print(f"  GET {asset_url} has no Link header")
print(f"  GET /config.js Cache-Control: {config_cc}")
print("  GET /config.js has no Link header")
PY

map_path="${asset}.map"
if ! code=$(curl -sS -D "${tmpdir}/map.headers" -o "${tmpdir}/map.body" -w '%{http_code}' \
  --max-time 10 "${base}${map_path}" 2>"${tmpdir}/map.err"); then
  echo "GET ${map_path} failed (last HTTP status: ${code:-none})" >&2
  if [ -s "${tmpdir}/map.err" ]; then
    cat "${tmpdir}/map.err" >&2
  fi
  exit 1
fi
if [ "$code" != "404" ]; then
  echo "GET ${map_path} returned ${code}, expected 404" >&2
  exit 1
fi
echo "GET ${map_path} returned 404"

if [ -n "${WEB_CONTAINER:-}" ]; then
  maps=""
  if ! maps=$(docker exec "$WEB_CONTAINER" sh -c 'find /usr/share/nginx/html -type f -name "*.map" -print' \
    2>"${tmpdir}/maps.err"); then
    if ! maps=$(sudo docker exec "$WEB_CONTAINER" sh -c 'find /usr/share/nginx/html -type f -name "*.map" -print' \
      2>"${tmpdir}/maps.err"); then
      echo "could not list source maps inside ${WEB_CONTAINER}" >&2
      if [ -s "${tmpdir}/maps.err" ]; then
        cat "${tmpdir}/maps.err" >&2
      fi
      exit 1
    fi
  fi
  if [ -n "${maps}" ]; then
    echo "web image contains source maps (must be stripped before the runner stage):" >&2
    printf '%s\n' "${maps}" >&2
    exit 1
  fi
  echo "web image has no *.map files"
fi
