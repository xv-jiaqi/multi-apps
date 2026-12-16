#!/usr/bin/env bash
# Edge access log: one JSON file on the caddy_data volume, credential headers
# deleted, request body not logged, rolling capped at about 500 MiB / 14 days.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
caddyfile="${root}/deploy/edge/Caddyfile"
root_site="${root}/deploy/edge/optional/root-web.caddy"
compose="${root}/deploy/edge/docker-compose.yml"
apply="${root}/deploy/edge/apply-edge-config.sh"
failed=0

ok() {
  echo "OK $1"
}

bad() {
  echo "FAIL $1" >&2
  failed=1
}

site_block() {
  local file="$1"
  local start_re="$2"
  awk -v start="$start_re" '
    $0 ~ start && !capture {
      capture = 1
      depth = 0
    }
    capture {
      line = $0
      if (line !~ /^[[:space:]]*#/) {
        print line
      }
      opens = gsub(/\{/, "{", line)
      closes = gsub(/\}/, "}", line)
      depth += opens - closes
      if (depth <= 0) exit
    }
  ' "$file"
}

require_import() {
  local name="$1"
  local file="$2"
  local start_re="$3"
  local body
  body="$(site_block "${file}" "${start_re}")"
  if [ -z "${body}" ]; then
    bad "${name}: site block not found"
    return
  fi
  if ! grep -Eq '^[[:space:]]*import cardhub_access_log[[:space:]]*$' <<< "${body}"; then
    bad "${name}: site block does not import cardhub_access_log"
    return
  fi
  ok "${name}"
}

require_import "api" "${caddyfile}" '^[{][$]API_DOMAIN[}]'
require_import "staging web" "${caddyfile}" '^[{][$]STAGING_WEB_DOMAIN[}]'
require_import "staging api" "${caddyfile}" '^[{][$]STAGING_API_DOMAIN[}]'
require_import "apex" "${root_site}" '^[{][$]ROOT_WEB_DOMAINS'
require_import "www" "${root_site}" '^[{][$]ROOT_WEB_REDIRECT_DOMAINS'

negative="$(mktemp -d)"
cat > "${negative}/Caddyfile" <<'EOF'
{$API_DOMAIN} {
	# import cardhub_access_log
	import cardhub_api_headers
}
EOF
if grep -Eq '^[[:space:]]*import cardhub_access_log[[:space:]]*$' <<< "$(site_block "${negative}/Caddyfile" '^[{][$]API_DOMAIN[}]')"; then
  bad "comment-only import was accepted"
else
  ok "comment-only import is rejected"
fi
rm -rf "${negative}"

global="$(site_block "${caddyfile}" '^[{]$')"
for line in \
  $'		exclude http.log.access' \
  $'		include http.log.access' \
  $'		output file /data/logs/access.log {' \
  $'			mode 644' \
  $'			roll_size 50MiB' \
  $'			roll_keep 9' \
  $'			roll_keep_for 336h'
do
  if ! grep -qxF "${line}" <<< "${global}"; then
    bad "global log block missing: ${line}"
  else
    ok "global ${line}"
  fi
done

# Backlog item 21: the redaction filter lives in one snippet, and every
# global logger (the access logger and the default logger, whose error-level
# lines carry the full request URI of a 502) imports it.
filter="$(site_block "${caddyfile}" '^[(]cardhub_log_filter[)] [{]')"
if [ -z "${filter}" ]; then
  bad "cardhub_log_filter snippet not found"
fi
for line in \
  $'	wrap json' \
  $'	request>headers>Authorization delete' \
  $'	request>headers>Proxy-Authorization delete' \
  $'	request>headers>Cookie delete' \
  $'	request>headers>Set-Cookie delete' \
  $'	request>headers>X-Api-Key delete' \
  $'	request>headers>X-Callback-Token delete' \
  $'	request>headers>Referer delete' \
  $'	resp_headers>Set-Cookie delete'
do
  if ! grep -qxF "${line}" <<< "${filter}"; then
    bad "cardhub_log_filter snippet missing: ${line}"
  else
    ok "cardhub_log_filter ${line}"
  fi
done

loggers="$(awk '
  /^\tlog [A-Za-z0-9_]+ \{$/ { name = $2; depth = 1; print name "\tBEGIN"; next }
  name != "" {
    line = $0
    print name "\t" line
    opens = gsub(/\{/, "{", line)
    closes = gsub(/\}/, "}", line)
    depth += opens - closes
    if (depth <= 0) name = ""
  }
' <<< "${global}")"
logger_names="$(cut -f1 <<< "${loggers}" | sort -u | grep -v '^$' || true)"
for required in default cardhub_access; do
  if ! grep -qxF "${required}" <<< "${logger_names}"; then
    bad "global block has no log ${required}"
  fi
done
while IFS= read -r name; do
  [ -z "${name}" ] && continue
  if grep -qxF "$(printf '%s\t\t\t\timport cardhub_log_filter' "${name}")" <<< "${loggers}"; then
    ok "global logger ${name} imports cardhub_log_filter"
  else
    bad "global logger ${name} does not import cardhub_log_filter"
  fi
done <<< "${logger_names}"

if grep -q 'request>uri query' "${caddyfile}"; then
  bad "Caddyfile still uses the case-sensitive query filter"
else
  ok "query filter is not the case-sensitive matcher"
fi
if ! grep -q '(?i)' "${caddyfile}" || ! grep -q '%54' "${caddyfile}" || ! grep -q '%69' "${caddyfile}"; then
  bad "Caddyfile regexp is missing case-insensitive or percent-encoded key bytes"
else
  ok "regexp matches any case and a once-encoded key"
fi

# CH-254: the WeChat callback's signed query must not reach the access log.
if python3 - "${caddyfile}" <<'PY'
import sys
text = open(sys.argv[1]).read()
def enc(ch):
    if ch == "_":
        return "(?:_|%5f)"
    return "(?:%s|%%%x|%%%x)" % (ch, ord(ch), ord(ch.upper()))
missing = []
for key in ("signature", "timestamp", "nonce", "echostr", "msg_signature", "openid"):
    rx = ('request>uri regexp "(?i)([?&])(' + "".join(enc(c) for c in key)
          + '(?:(?:[[]|]|%5b|%5d)[^&=]*)?)(?:=[^&]*)?(&|$)" "$1$2=REDACTED$3"')
    if rx not in text:
        missing.append(key)
if missing:
    print("missing " + ",".join(missing), file=sys.stderr)
    sys.exit(1)
PY
then
  ok "WeChat callback signature, timestamp, nonce, echostr, msg_signature and openid are redacted"
else
  bad "Caddyfile does not redact the WeChat callback signature, timestamp, nonce, echostr, msg_signature and openid"
fi

if grep -q 'request>body\|request>headers>.*body' "${caddyfile}"; then
  bad "Caddyfile logs a request body field"
else
  ok "Caddyfile does not log request bodies"
fi

if ! grep -qxF '      - ./:/etc/caddy:ro' "${compose}"; then
  bad "edge compose no longer bind-mounts the Caddyfile directory"
else
  ok "Caddyfile directory mount is unchanged"
fi
if ! grep -qxF '      - caddy_data:/data' "${compose}"; then
  bad "caddy_data volume is not mounted at /data"
else
  ok "access log volume is the existing caddy_data mount"
fi
if ! grep -qxF "    max-size: '10m'" "${compose}" || ! grep -qxF "    max-file: '5'" "${compose}"; then
  bad "edge json-file rotation is not 10m x 5"
else
  ok "edge json-file rotation is 10m x 5"
fi
if ! grep -q 'mkdir -p /data/logs' "${apply}"; then
  bad "apply-edge-config.sh does not create /data/logs"
else
  ok "edge apply creates /data/logs"
fi

if [ "${CI:-}" = "true" ] && [ -z "${CADDY_BIN:-}" ]; then
  echo "FAIL CADDY_BIN is required when CI=true; the live Caddy test must not be skipped" >&2
  exit 1
fi
caddy_bin="${CADDY_BIN:-}"
if [ -z "${caddy_bin}" ] && command -v caddy >/dev/null 2>&1; then
  caddy_bin="$(command -v caddy)"
fi

if [ -z "${caddy_bin}" ]; then
  echo "SKIP caddy adapt and live log; set CADDY_BIN"
else
  echo "Running live Caddy access-log test with CADDY_BIN=${caddy_bin}"
  "${caddy_bin}" version
  work="$(mktemp -d)"
  (
    cd "${root}/deploy/edge"
    ENV_NAME=prod \
      API_DOMAIN=api.card-hub.app \
      STAGING_WEB_DOMAIN=staging.card-hub.app \
      STAGING_API_DOMAIN=api-staging.card-hub.app \
      ROOT_WEB_DOMAINS=card-hub.app \
      ROOT_WEB_REDIRECT_DOMAINS=www.card-hub.app \
      ROOT_WEB_REDIRECT_TARGET=card-hub.app \
      "${caddy_bin}" adapt --config Caddyfile --adapter caddyfile > "${work}/adapted.json"
  )
  python3 - "${work}/adapted.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
logs = data["logging"]["logs"]
access = logs["cardhub_access"]
writer = access["writer"]
fields = access["encoder"]["fields"]
expected = {
    "request>headers>Authorization": {"filter": "delete"},
    "request>headers>Proxy-Authorization": {"filter": "delete"},
    "request>headers>Cookie": {"filter": "delete"},
    "request>headers>Set-Cookie": {"filter": "delete"},
    "request>headers>X-Api-Key": {"filter": "delete"},
    "request>headers>X-Callback-Token": {"filter": "delete"},
    "request>headers>Referer": {"filter": "delete"},
    "resp_headers>Set-Cookie": {"filter": "delete"},
}
uri_filter = fields.get("request>uri") or {}
ops = uri_filter.get("operations") or []
problems = []
if writer.get("filename") != "/data/logs/access.log":
    problems.append(f"filename {writer.get('filename')}")
if writer.get("roll_size_mb") != 50 or writer.get("roll_keep") != 9 or writer.get("roll_keep_days") != 14:
    problems.append(f"roll {writer.get('roll_size_mb')} {writer.get('roll_keep')} {writer.get('roll_keep_days')}")
if writer.get("mode") != "0644":
    problems.append(f"mode {writer.get('mode')}")
if access["encoder"].get("wrap", {}).get("format") != "json":
    problems.append("encoder is not json")
header_fields = {key: value for key, value in fields.items() if key != "request>uri"}
if header_fields != expected:
    problems.append(f"header fields {header_fields}")
if uri_filter.get("filter") != "multi_regexp":
    problems.append(f"uri filter {uri_filter.get('filter')}")
if len(ops) < 7:
    problems.append(f"expected case-insensitive regexp ops, got {len(ops)}")
joined = "\n".join(op.get("regexp", "") for op in ops)
if "(?i)" not in joined or "%54" not in joined or "%69" not in joined or "(&|$)" not in joined:
    problems.append("regexp ops are not case-insensitive, percent-aware, and bounded")
if not any(op.get("value") == "$1$2=REDACTED$3" for op in ops):
    problems.append("missing REDACTED replacement")
if not any(op.get("regexp") == "&" and op.get("value") == "&&" for op in ops):
    problems.append("missing ampersand-doubling step")
if "http.log.access" not in (access.get("include") or []):
    problems.append(f"include {access.get('include')}")
if "http.log.access" not in (logs["default"].get("exclude") or []):
    problems.append(f"default exclude {logs['default'].get('exclude')}")
# Backlog item 21: the default logger writes the error-level lines of a
# failed request, so its encoder must redact exactly like the access log.
for name, logger in logs.items():
    if logger.get("encoder") != access["encoder"]:
        problems.append(f"logger {name} encoder differs from the access log encoder")
names = data["apps"]["http"]["servers"]["srv0"]["logs"]["logger_names"]
for host in (
    "card-hub.app",
    "www.card-hub.app",
    "api.card-hub.app",
    "staging.card-hub.app",
    "api-staging.card-hub.app",
):
    if host not in names:
        problems.append(f"missing host {host}")
if problems:
    print("FAIL adapt: " + "; ".join(problems), file=sys.stderr)
    sys.exit(1)
print("OK caddy adapt access log")
PY

  py_port=18095
  caddy_port=18094
  dead_port=18096
  cat > "${work}/upstream.py" <<PY
from http.server import BaseHTTPRequestHandler, HTTPServer

class Handler(BaseHTTPRequestHandler):
    def _ok(self):
        body = b"ok"
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Set-Cookie", "session=super-secret")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._ok()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        self.rfile.read(n)
        self._ok()

    def log_message(self, fmt, *args):
        return

HTTPServer(("127.0.0.1", ${py_port}), Handler).serve_forever()
PY
  python3 "${work}/upstream.py" &
  py_pid=$!
  awk '
    BEGIN { inserted = 0 }
    /^\{$/ && !inserted {
      print
      print "\tadmin off"
      print "\tauto_https off"
      inserted = 1
      next
    }
    { print }
  ' "${caddyfile}" > "${work}/global.caddy"
  # Keep the global options and the access-log snippet. Drop the real sites,
  # which bind 443. Rewrite only the log path so this test can read the file.
  awk '
    $0 ~ /^\(cardhub_access_log\) \{/ && !capture {
      capture = 1
      depth = 0
    }
    capture {
      print
      opens = gsub(/\{/, "{", $0)
      closes = gsub(/\}/, "}", $0)
      depth += opens - closes
      if (depth <= 0) exit
    }
  ' "${caddyfile}" > "${work}/snippet.caddy"
  awk '
    BEGIN { capture = 0; depth = 0; done = 0 }
    /^\{\$/ { exit }
    done { next }
    /^\{$/ && !capture { capture = 1; depth = 0 }
    capture {
      print
      opens = gsub(/\{/, "{", $0)
      closes = gsub(/\}/, "}", $0)
      depth += opens - closes
      if (capture && depth <= 0) { done = 1; capture = 0 }
    }
  ' "${work}/global.caddy" \
    | sed "s#/data/logs/access.log#${work}/access.log#" > "${work}/Caddyfile"
  # The redaction filter snippet sits above the global block, so the global
  # block copy above dropped it. Snippets are resolved after the whole file is
  # read, and an import only finds a snippet defined above it, so the copy
  # goes in front of the global block.
  awk '
    $0 ~ /^\(cardhub_log_filter\) \{/ && !capture {
      capture = 1
      depth = 0
    }
    capture {
      print
      opens = gsub(/\{/, "{", $0)
      closes = gsub(/\}/, "}", $0)
      depth += opens - closes
      if (depth <= 0) exit
    }
  ' "${caddyfile}" > "${work}/filter.caddy"
  cat "${work}/Caddyfile" >> "${work}/filter.caddy"
  mv "${work}/filter.caddy" "${work}/Caddyfile"
  cat "${work}/snippet.caddy" >> "${work}/Caddyfile"
  cat >> "${work}/Caddyfile" <<EOF

:${caddy_port} {
	import cardhub_access_log
	reverse_proxy 127.0.0.1:${py_port}
}

# Nothing listens on port 1, so every request is a 502 and Caddy writes an
# error-level line, with the full request URI, on its default logger.
:${dead_port} {
	import cardhub_access_log
	reverse_proxy 127.0.0.1:1
}
EOF
  if ! "${caddy_bin}" validate --config "${work}/Caddyfile" --adapter caddyfile >"${work}/validate.out" 2>&1; then
    cat "${work}/validate.out" >&2
    exit 1
  fi
  "${caddy_bin}" run --config "${work}/Caddyfile" --adapter caddyfile >"${work}/caddy.err" 2>&1 &
  caddy_pid=$!
  cleanup() {
    if [ -n "${caddy_pid:-}" ]; then
      kill "${caddy_pid}" >/dev/null 2>&1 || true
      wait "${caddy_pid}" >/dev/null 2>&1 || true
    fi
    if [ -n "${py_pid:-}" ]; then
      kill "${py_pid}" >/dev/null 2>&1 || true
      wait "${py_pid}" >/dev/null 2>&1 || true
    fi
  }
  trap cleanup EXIT
  ready=0
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if curl -sf -o /dev/null -H 'Content-Type: text/plain' --data 'x' "http://127.0.0.1:${caddy_port}/" 2>/dev/null; then
      ready=1
      break
    fi
    sleep 0.2
  done
  if [ "${ready}" -ne 1 ]; then
    echo "FAIL caddy did not start" >&2
    cat "${work}/caddy.err" >&2 || true
    exit 1
  fi
  curl -sS -D "${work}/headers" -o "${work}/body" \
    -H 'Authorization: Bearer super-secret-token' \
    -H 'Cookie: session=super-secret-cookie' \
    -H 'Set-Cookie: inbound=nope' \
    -H 'X-Request-Id: trace-me' \
    --data 'password=hunter2-secret-body' \
    "http://127.0.0.1:${caddy_port}/trpc/auth.login,auth.login" >/dev/null
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/x?batch=1&input={\"email\":\"a@b.c\"}"
  jwt='eyJhbGciOiJub25lIn0.payload.sig'
  curl -g -sS -o /dev/null \
    -H "Referer: http://127.0.0.1:${caddy_port}/trpc/auth.me?input={\"token\":\"${jwt}\"}" \
    -H 'X-Api-Key: super-api-key-value' \
    -H 'Proxy-Authorization: Basic c2VjcmV0' \
    "http://127.0.0.1:${caddy_port}/trpc/auth.me?input={\"token\":\"${jwt}\"}&token=${jwt}&access_token=${jwt}"
  curl -g -sS -o /dev/null \
    -H "Referer: http://example.test/trpc/auth.me?TOKEN=${jwt}" \
    "http://127.0.0.1:${caddy_port}/trpc/case/upper?BATCH=1&INPUT={\"email\":\"upper@leak.test\"}&TOKEN=LEAKUPPER&CODE=LEAKCODE&ACCESS_TOKEN=LEAKAT&REFRESH_TOKEN=LEAKRT&ID_TOKEN=LEAKID&RESET_TOKEN=LEAKRESET"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/case/mixed?Batch=1&Input=LEAKMIXED&Token=LEAKMIXED&Access_Token=LEAKMIXED"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/case/dup?batch=1&token=LEAKDUP1&TOKEN=LEAKDUP2&Token=LEAKDUP3"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/case/enc?batch=1&%69nput=LEAKENC&%54OKEN=LEAKENC"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/case/dup3?token=LEAKDUPA&token=LEAKDUPB&TOKEN=LEAKDUPC"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/case/full?%54%4F%4B%45%4E=LEAKFULL&%74oken=LEAK74"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/keep?tokenize=abc&token_type=bearer&inputs=keep&input_mode=dark&code_challenge=CH&mytoken=abc&q=token&codex=1&tokens=1&tokenx=plain"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/keep2?access_token=LEAKAT2&tokens=k"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/pos/start?token=LEAKPOS1&x=1"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/pos/end?x=1&token=LEAKPOS2"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/pos/empty?token="
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/pos/bare?token"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/pos/bare2?x=1&token"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/in/only?input=S"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/in/tail?x=1&input=S"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/in/both?input=S&input=S2"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/frag?q=a&token=LEAKFRAG#frag"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/arr?token[]=LEAKBR1&TOKEN[0]=LEAKBR2&token%5B%5D=LEAKBR3&access_token[]=LEAKBRAT"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/in?batch=1&input[a]=LEAKBRIN&INPUT[0]=LEAKBRIN2"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/enc?input%5Ba%5D=LEAKBRINENC&token%5b0%5d=LEAKBRLOW"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/keep?tokens[]=1&filter[token]=x"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/gap?token[=LEAKGAP1&token]=LEAKGAP2&token%5B=LEAKGAP3&token[a]b=LEAKGAP4&input[=LEAKGAP5&INPUT]=LEAKGAP6&code[x]=LEAKGAP7&code_challenge[x]=keep&tokens[]=1&filter[token]=x&tokenize=abc"
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/br/bad?token%5B%E0%A4%A%5D=LEAKBADENC&%E0%A4%A=1&token=LEAKBADVAL"
  # `&` splits the query before `]` closes, so the value on `b]` stays.
  curl -g -sS -o /dev/null \
    "http://127.0.0.1:${caddy_port}/trpc/gap/amp?token[a&b]=GAPAMP&keep=1"
  curl -g -sS -o /dev/null \
    -H 'X-Callback-Token: LEAKCBTOKEN200' \
    "http://127.0.0.1:${caddy_port}/internal/wechat/media-check?signature=LEAKWXSIG&timestamp=LEAKWXTS&nonce=LEAKWXNONCE&echostr=LEAKWXECHO&Signature=LEAKWXUPPER&%6Eonce=LEAKWXENC&openid=LEAKWXOPENID&encrypt_type=aes&msg_signature=LEAKWXMSGSIG&Msg_Signature=LEAKWXMSGUPPER&%6Fpenid=LEAKWXOPENENC&msg%5Fsignature=LEAKWXMSGENC&OPENID[]=LEAKWXOPENARR&keep=1"
  # A 502 is logged by Caddy's default logger (stderr), not by the access
  # logger: the callback's signed query, openid and token must not be there.
  status502="$(curl -g -sS -o /dev/null -w '%{http_code}' \
    -H 'X-Callback-Token: LEAKCBTOKEN502' \
    -H 'x-callback-token: LEAKCBTOKEN502LOWER' \
    -H 'X-Api-Key: LEAKAPIKEY502' \
    -H 'x-api-key: LEAKAPIKEY502LOWER' \
    "http://127.0.0.1:${dead_port}/internal/wechat/media-check/?signature=LEAK502SIG&timestamp=LEAK502TS&nonce=LEAK502NONCE&echostr=LEAK502ECHO&msg_signature=LEAK502MSGSIG&openid=LEAK502OPENID&token=LEAK502TOKEN&access_token=LEAK502AT&keep=502")"
  if [ "${status502}" != "502" ]; then
    bad "dead upstream probe returned ${status502}, expected 502"
  fi
  sleep 0.3
  if [ ! -s "${work}/access.log" ]; then
    bad "live access log was not written"
    cat "${work}/caddy.err" >&2 || true
  else
    python3 - "${work}/access.log" "${work}/headers" "${work}/caddy.err" <<'PY'
import json, sys
from pathlib import Path
log_path, headers_path, err_path = sys.argv[1:]
lines = [json.loads(line) for line in Path(log_path).read_text().splitlines() if line.strip()]
blob = Path(log_path).read_text()
err = Path(err_path).read_text()
response_headers = Path(headers_path).read_text()
problems = []
needles = [
    "super-secret-token",
    "super-secret-cookie",
    "hunter2-secret-body",
    "inbound=nope",
    "session=super-secret",
    "Bearer",
    "a@b.c",
    "a%40b.c",
    "eyJhbGciOiJub25lIn0.payload.sig",
    "eyJ",
    "super-api-key-value",
    "c2VjcmV0",
    "upper@leak.test",
    "LEAKUPPER",
    "LEAKCODE",
    "LEAKAT",
    "LEAKRT",
    "LEAKID",
    "LEAKRESET",
    "LEAKMIXED",
    "LEAKDUP1",
    "LEAKDUP2",
    "LEAKDUP3",
    "LEAKENC",
    "LEAKDUPA",
    "LEAKDUPB",
    "LEAKDUPC",
    "LEAKFULL",
    "LEAK74",
    "LEAKAT2",
    "LEAKPOS1",
    "LEAKPOS2",
    "LEAKFRAG",
    "LEAKBR1",
    "LEAKBR2",
    "LEAKBR3",
    "LEAKBRAT",
    "LEAKBRIN",
    "LEAKBRIN2",
    "LEAKBRINENC",
    "LEAKBRLOW",
    "LEAKGAP1",
    "LEAKGAP2",
    "LEAKGAP3",
    "LEAKGAP4",
    "LEAKGAP5",
    "LEAKGAP6",
    "LEAKGAP7",
    "LEAKBADENC",
    "LEAKBADVAL",
    "LEAK502SIG",
    "LEAK502TS",
    "LEAK502NONCE",
    "LEAK502ECHO",
    "LEAK502TOKEN",
    "LEAKCBTOKEN",
    "LEAKAPIKEY",
    "LEAK502AT",
]
for needle in needles:
    if needle in blob:
        problems.append(f"log contains {needle}")
    if needle in err:
        problems.append(f"stderr contains {needle}")
for line in lines:
    uri = ((line.get("request") or {}).get("uri") or "")
    if "/trpc/" in uri:
        print(f"PROOF uri={uri}")
email = [line for line in lines if "/trpc/x" in json.dumps(line)]
if not email:
    problems.append("GET /trpc/x was not logged")
else:
    uri = (email[-1].get("request") or {}).get("uri") or ""
    if not uri.startswith("/trpc/x"):
        problems.append(f"path lost on /trpc/x: {uri}")
    if "batch=1" not in uri:
        problems.append(f"batch param lost: {uri}")
    if "input" in uri:
        problems.append(f"input query remained: {uri}")
    else:
        print("PROOF line=" + json.dumps(email[-1], separators=(",", ":")))
def one(path):
    hits = []
    for line in lines:
        uri = (line.get("request") or {}).get("uri") or ""
        if uri == path or uri.startswith(path + "?"):
            hits.append(line)
    return hits[-1] if hits else None

auth_line = one("/trpc/auth.me")
if auth_line is None:
    problems.append("GET /trpc/auth.me was not logged")
else:
    raw = json.dumps(auth_line)
    req_headers = (auth_line.get("request") or {}).get("headers") or {}
    if "Referer" in req_headers or "referer" in req_headers:
        problems.append(f"Referer kept: {req_headers}")
    if "X-Api-Key" in req_headers or "Proxy-Authorization" in req_headers:
        problems.append(f"credential header kept: {req_headers}")
    uri = (auth_line.get("request") or {}).get("uri") or ""
    if not uri.startswith("/trpc/auth.me"):
        problems.append(f"path lost on /trpc/auth.me: {uri}")
    if "token=REDACTED" not in uri or "access_token=REDACTED" not in uri:
        problems.append(f"token query was not redacted: {uri}")
    if "input" in uri.lower() or "eyJ" in raw:
        problems.append(f"jwt still in auth.me line: {raw}")
    else:
        print("PROOF line=" + json.dumps(auth_line, separators=(",", ":")))

def expect_case(prefix, required, banned_keys):
    line = one(prefix)
    if line is None:
        problems.append(f"missing {prefix}")
        return
    uri = (line.get("request") or {}).get("uri") or ""
    raw = json.dumps(line)
    req_headers = (line.get("request") or {}).get("headers") or {}
    if "Referer" in req_headers or "referer" in req_headers:
        problems.append(f"Referer kept on {prefix}")
    for piece in required:
        if piece not in uri:
            problems.append(f"{prefix} missing {piece}: {uri}")
    lowered = uri.lower()
    for key in banned_keys:
        if key.lower() in lowered:
            problems.append(f"{prefix} still has {key}: {uri}")
    print("PROOF line=" + json.dumps(line, separators=(",", ":")))

expect_case(
    "/trpc/case/upper",
    [
        "BATCH=1",
        "TOKEN=REDACTED",
        "CODE=REDACTED",
        "ACCESS_TOKEN=REDACTED",
        "REFRESH_TOKEN=REDACTED",
        "ID_TOKEN=REDACTED",
        "RESET_TOKEN=REDACTED",
    ],
    ["input"],
)
expect_case(
    "/trpc/case/mixed",
    ["Batch=1", "Token=REDACTED", "Access_Token=REDACTED"],
    ["input"],
)
expect_case(
    "/trpc/case/dup",
    ["batch=1", "token=REDACTED", "TOKEN=REDACTED", "Token=REDACTED"],
    ["input"],
)
expect_case(
    "/trpc/case/enc",
    ["batch=1", "%54OKEN=REDACTED"],
    ["input", "%69nput", "%69NPUT"],
)
expect_case(
    "/trpc/case/dup3",
    ["token=REDACTED", "TOKEN=REDACTED"],
    ["input"],
)
dup3 = one("/trpc/case/dup3")
if dup3 is not None and (dup3.get("request") or {}).get("uri", "").count("REDACTED") < 3:
    problems.append(f"duplicate tokens were not all redacted: {(dup3.get('request') or {}).get('uri')}")
expect_case(
    "/trpc/case/full",
    ["%54%4F%4B%45%4E=REDACTED", "%74oken=REDACTED"],
    ["input"],
)
expect_case(
    "/trpc/pos/start",
    ["token=REDACTED", "x=1"],
    ["input"],
)
expect_case(
    "/trpc/pos/end",
    ["x=1", "token=REDACTED"],
    ["input"],
)
expect_case("/trpc/pos/empty", ["token=REDACTED"], ["input"])
expect_case("/trpc/pos/bare", ["token=REDACTED"], ["input"])
expect_case("/trpc/pos/bare2", ["x=1", "token=REDACTED"], ["input"])
expect_case(
    "/trpc/keep2",
    ["access_token=REDACTED", "tokens=k"],
    ["input"],
)

def expect_exact(path, query):
    line = one(path)
    want = path if query == "" else f"{path}?{query}"
    if line is None:
        problems.append(f"missing {path}")
        return
    uri = (line.get("request") or {}).get("uri") or ""
    if uri != want:
        problems.append(f"changed {path}: got {uri} want {want}")
    else:
        print(f"PROOF unchanged uri={uri}")

expect_exact(
    "/trpc/keep",
    "tokenize=abc&token_type=bearer&inputs=keep&input_mode=dark&code_challenge=CH&mytoken=abc&q=token&codex=1&tokens=1&tokenx=plain",
)
expect_exact("/trpc/in/only", "")
expect_exact("/trpc/in/tail", "x=1")
expect_exact("/trpc/in/both", "")
expect_case(
    "/trpc/br/arr",
    ["token[]=REDACTED", "TOKEN[0]=REDACTED", "token%5B%5D=REDACTED", "access_token[]=REDACTED"],
    ["input"],
)
expect_exact("/trpc/br/in", "batch=1")
expect_case(
    "/trpc/br/enc",
    ["token%5b0%5d=REDACTED"],
    ["input", "%5ba", "%5Ba"],
)
expect_exact("/trpc/br/keep", "tokens[]=1&filter[token]=x")
expect_exact(
    "/trpc/br/gap",
    "token[=REDACTED&token]=REDACTED&token%5B=REDACTED&token[a]b=REDACTED&code[x]=REDACTED&code_challenge[x]=keep&tokens[]=1&filter[token]=x&tokenize=abc",
)
expect_exact(
    "/trpc/br/bad",
    "token%5B%E0%A4%A%5D=REDACTED&%E0%A4%A=1&token=REDACTED",
)
expect_exact("/trpc/gap/amp", "token[a=REDACTED&b]=GAPAMP&keep=1")
expect_case(
    "/internal/wechat/media-check",
    [
        "signature=REDACTED",
        "timestamp=REDACTED",
        "nonce=REDACTED",
        "echostr=REDACTED",
        "openid=REDACTED",
        "encrypt_type=aes",
        "msg_signature=REDACTED",
        "Msg_Signature=REDACTED",
        "msg%5Fsignature=REDACTED",
        "OPENID[]=REDACTED",
        "keep=1",
    ],
    [
        "LEAKWXSIG", "LEAKWXTS", "LEAKWXNONCE", "LEAKWXECHO", "LEAKWXUPPER", "LEAKWXENC",
        "LEAKWXOPENID", "LEAKWXMSGSIG", "LEAKWXMSGUPPER", "LEAKWXOPENENC", "LEAKWXMSGENC",
        "LEAKWXOPENARR",
    ],
)
frag = one("/trpc/frag")
if frag is None:
    problems.append("missing fragment request")
else:
    uri = (frag.get("request") or {}).get("uri") or ""
    if uri != "/trpc/frag?q=a&token=REDACTED" or "#frag" in json.dumps(frag):
        problems.append(f"fragment request logged as {uri}")
    else:
        print("PROOF line=" + json.dumps(frag, separators=(",", ":")))
hit = [line for line in lines if "/trpc/auth.login,auth.login" in json.dumps(line)]
if not hit:
    problems.append("uri was not logged")
else:
    line = hit[-1]
    req = line.get("request") or {}
    if req.get("headers", {}).get("X-Request-Id") != ["trace-me"]:
        problems.append(f"X-Request-Id {req.get('headers')}")
    if "body" in line or "body" in req:
        problems.append("request body field is present")
    if int(line.get("bytes_read") or 0) <= 0:
        problems.append(f"bytes_read {line.get('bytes_read')}")
if "Set-Cookie:" not in response_headers or "session=super-secret" not in response_headers:
    problems.append("response dropped Set-Cookie")

# 502 probe (backlog item 21): Caddy's error log goes to stderr through the
# default logger. It must show the callback URI as redacted as the access log.
def uris_with(text, marker, key):
    found = []
    for raw in text.splitlines():
        try:
            entry = json.loads(raw)
        except ValueError:
            continue
        uri = ((entry.get("request") or {}).get("uri") or "")
        if marker in uri:
            found.append((entry.get(key), uri))
    return found

access_502 = uris_with(blob, "keep=502", "logger")
error_502 = uris_with(err, "keep=502", "logger")
if len(access_502) != 1:
    problems.append(f"expected one access-log line for the 502 probe, got {access_502}")
if not error_502:
    problems.append("the 502 probe left no request line on stderr; the error-log check would pass for nothing")
for logger, uri in error_502:
    if access_502 and uri != access_502[0][1]:
        problems.append(f"stderr {logger} logged {uri}, the access log logged {access_502[0][1]}")
    print("PROOF stderr " + str(logger) + " uri=" + uri)
# openid and msg_signature (CH-257 PR A) are in cardhub_log_filter, so
# neither logger may hold their values, and both must keep the redacted key.
for needle in ("LEAK502OPENID", "LEAK502MSGSIG"):
    if needle in blob:
        problems.append(f"log contains {needle}")
    if needle in err:
        problems.append(f"stderr contains {needle}")
for logger, uri in access_502 + error_502:
    for kept in ("msg_signature=REDACTED", "openid=REDACTED"):
        if kept not in uri:
            problems.append(f"{logger} 502 line lost {kept}: {uri}")
if problems:
    print("FAIL live access log: " + "; ".join(problems), file=sys.stderr)
    sys.exit(1)
print("OK live access log deletes credential headers and omits the body")
PY
  fi
  cleanup
  trap - EXIT
  caddy_pid=""
  py_pid=""
  rm -rf "${work}"
fi

if [ "${failed}" -ne 0 ]; then
  exit 1
fi
