#!/bin/sh
set -eu

CONFIG_FILE=${CARDHUB_CONFIG_FILE:-/usr/share/nginx/html/config.js}
ROBOTS_FILE=${CARDHUB_ROBOTS_FILE:-/usr/share/nginx/html/robots.txt}
INDEX_FILE=${CARDHUB_INDEX_FILE:-/usr/share/nginx/html/index.html}
CSP_SCRIPT_HASHES_FILE=${CARDHUB_CSP_SCRIPT_HASHES_FILE:-/etc/nginx/cardhub/csp-script-hashes.txt}
TRPC_URL_VALUE=${TRPC_URL:-}
SENTRY_DSN_VALUE=${SENTRY_DSN:-}
SENTRY_ENVIRONMENT_VALUE=${SENTRY_ENVIRONMENT:-}
GIT_SHA_VALUE=${GIT_SHA:-}
PUBLIC_WEB_ORIGIN_VALUE=${PUBLIC_WEB_ORIGIN:-}
UPLOAD_ORIGIN_VALUE=${CARDHUB_UPLOAD_ORIGIN:-}
ENV_NAME_VALUE=${ENV_NAME:-}

reject_control_chars() {
  name=$1
  value=$2

  if [ "$(printf '%s' "$value" | LC_ALL=C tr -d '\000-\037\177')" != "$value" ]; then
    echo "ERROR: $name must not contain control characters, including newlines or carriage returns." >&2
    exit 1
  fi
}

reject_js_string_breakout() {
  name=$1
  value=$2

  reject_control_chars "$name" "$value"
  if printf '%s' "$value" | grep -Eq '[[:space:]"\\]'; then
    echo "ERROR: $name must not contain whitespace, quotes, or backslashes." >&2
    exit 1
  fi
}

escape_js_string() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

write_config_pair() {
  key=$1
  value=$2

  if [ "$first_config_pair" = true ]; then
    first_config_pair=false
  else
    printf ',\n' >> "$CONFIG_FILE"
  fi

  printf '  %s: "%s"' "$key" "$(escape_js_string "$value")" >> "$CONFIG_FILE"
}


validate_written_config() {
  if [ ! -f "$CONFIG_FILE" ]; then
    echo "ERROR: config.js is missing required field TRPC_URL." >&2
    exit 1
  fi
  if ! grep -Eq '^[[:space:]]*TRPC_URL: "' "$CONFIG_FILE"; then
    echo "ERROR: config.js is missing required field TRPC_URL." >&2
    exit 1
  fi
  written_trpc=$(sed -n 's/^[[:space:]]*TRPC_URL: "\(.*\)".*/\1/p' "$CONFIG_FILE")
  if ! printf '%s' "$written_trpc" | grep -Eq '^https?://[^[:space:]"\\;'"'"']+/trpc$'; then
    echo "ERROR: config.js field TRPC_URL has an invalid format." >&2
    exit 1
  fi
}

reject_control_chars "TRPC_URL" "$TRPC_URL_VALUE"

if ! printf '%s' "$TRPC_URL_VALUE" | grep -Eq '^https?://[^[:space:]"\\;'"'"']+/trpc$'; then
  echo "ERROR: TRPC_URL must be set to a full http(s) URL ending in /trpc without whitespace, quotes, backslashes, or semicolons (for example: https://api.card-hub.app/trpc)." >&2
  exit 1
fi

if [ -n "$SENTRY_DSN_VALUE" ]; then
  reject_js_string_breakout "SENTRY_DSN" "$SENTRY_DSN_VALUE"
  if ! printf '%s' "$SENTRY_DSN_VALUE" | grep -Eq '^https?://[^[:space:]"\\]+$'; then
    echo "ERROR: SENTRY_DSN must be a full http(s) URL without whitespace, quotes, or backslashes." >&2
    exit 1
  fi
fi

if [ -n "$SENTRY_ENVIRONMENT_VALUE" ]; then
  reject_js_string_breakout "SENTRY_ENVIRONMENT" "$SENTRY_ENVIRONMENT_VALUE"
fi

if [ -n "$GIT_SHA_VALUE" ] && [ "$GIT_SHA_VALUE" != unknown ]; then
  reject_js_string_breakout "GIT_SHA" "$GIT_SHA_VALUE"
fi

# Empty keeps the image's robots.txt (production sitemap). A set value rewrites
# the Sitemap line so staging and production share one image.
if [ -n "$PUBLIC_WEB_ORIGIN_VALUE" ]; then
  reject_control_chars "PUBLIC_WEB_ORIGIN" "$PUBLIC_WEB_ORIGIN_VALUE"
  if ! printf '%s' "$PUBLIC_WEB_ORIGIN_VALUE" | grep -Eq '^https?://[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(:[0-9]{1,5})?$'; then
    echo "ERROR: PUBLIC_WEB_ORIGIN must be an absolute http(s) origin without a path, query, or trailing slash." >&2
    exit 1
  fi
  origin_port=$(printf '%s' "$PUBLIC_WEB_ORIGIN_VALUE" | sed -n 's/.*:\([0-9][0-9]*\)$/\1/p')
  if [ -n "$origin_port" ]; then
    # dash has no 10# prefix. Strip leading zeros so 08 is not an octal error.
    origin_port_num=$(printf '%s' "$origin_port" | sed 's/^0*//')
    if [ -z "$origin_port_num" ]; then
      origin_port_num=0
    fi
    if [ "$origin_port_num" -lt 1 ] || [ "$origin_port_num" -gt 65535 ]; then
      echo "ERROR: PUBLIC_WEB_ORIGIN must be an absolute http(s) origin without a path, query, or trailing slash." >&2
      exit 1
    fi
  fi
fi

# CH-208 §208-72: the browser PUTs the image straight to object storage, so its
# origin must be in connect-src. Empty adds nothing. Only a plain origin is
# accepted, so the value cannot inject other CSP directives. The variable is
# optional: a malformed value, or an http value when ENV_NAME=prod, is left
# out with one warning that names the variable only, and the container still
# starts.
if [ -n "$UPLOAD_ORIGIN_VALUE" ]; then
  upload_origin_valid=1
  if [ "$(printf '%s' "$UPLOAD_ORIGIN_VALUE" | LC_ALL=C tr -d '\000-\037\177')" != "$UPLOAD_ORIGIN_VALUE" ]; then
    upload_origin_valid=0
  elif ! printf '%s' "$UPLOAD_ORIGIN_VALUE" | grep -Eq '^https?://[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(:[0-9]{1,5})?$'; then
    upload_origin_valid=0
  fi
  # Production (ENV_NAME=prod after trimming, the same rule as the api's
  # isProdEnvName) only accepts an https upload origin.
  upload_env_name=$(printf '%s' "$ENV_NAME_VALUE" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  if [ "$upload_origin_valid" -eq 1 ] && [ "$upload_env_name" = "prod" ]; then
    case "$UPLOAD_ORIGIN_VALUE" in
      https://*) ;;
      *) upload_origin_valid=0 ;;
    esac
  fi
  if [ "$upload_origin_valid" -eq 0 ]; then
    echo "WARNING: CARDHUB_UPLOAD_ORIGIN is not an allowed upload origin; it is not added to the CSP." >&2
    UPLOAD_ORIGIN_VALUE=
  fi
fi

printf 'window.__CARDHUB_CONFIG__ = {\n' > "$CONFIG_FILE"
first_config_pair=true
write_config_pair "TRPC_URL" "$TRPC_URL_VALUE"

if [ -n "$SENTRY_DSN_VALUE" ]; then
  write_config_pair "SENTRY_DSN" "$SENTRY_DSN_VALUE"
fi

if [ -n "$SENTRY_ENVIRONMENT_VALUE" ]; then
  write_config_pair "SENTRY_ENVIRONMENT" "$SENTRY_ENVIRONMENT_VALUE"
fi

if [ -n "$GIT_SHA_VALUE" ] && [ "$GIT_SHA_VALUE" != unknown ]; then
  write_config_pair "GIT_SHA" "$GIT_SHA_VALUE"
fi

printf '\n};\n' >> "$CONFIG_FILE"

validate_written_config

# CH-255 A: the inline early-start script in index.html runs before config.js,
# so it reads TRPC_URL from <meta name="cardhub-trpc-url">. Only a plain
# scheme://host[:port][/path]/trpc goes into the HTML attribute; anything else
# leaves it empty and the page just skips the early series request.
if [ ! -f "$INDEX_FILE" ]; then
  echo "ERROR: $INDEX_FILE is missing." >&2
  exit 1
fi
meta_count=$(grep -c '<meta name="cardhub-trpc-url" content="[^"]*" />' "$INDEX_FILE" || true)
if [ "$meta_count" != 1 ]; then
  echo "ERROR: index.html must contain exactly one <meta name=\"cardhub-trpc-url\"> placeholder (found $meta_count)." >&2
  exit 1
fi
meta_trpc_url=""
if printf '%s' "$TRPC_URL_VALUE" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~-]+)*/trpc$'; then
  meta_trpc_url=$TRPC_URL_VALUE
else
  echo "WARNING: TRPC_URL is not a plain URL; index.html gets an empty cardhub-trpc-url meta, so the series page skips its early request." >&2
fi
sed -i "s|<meta name=\"cardhub-trpc-url\" content=\"[^\"]*\" />|<meta name=\"cardhub-trpc-url\" content=\"${meta_trpc_url}\" />|" "$INDEX_FILE"

# CH-255 A: sha256 sources for the inline scripts in index.html, computed by
# the web build (vite-plugins/early-start.ts) and copied here by Dockerfile.web.
# Required: without them CSP would block the inline script.
if [ ! -s "$CSP_SCRIPT_HASHES_FILE" ]; then
  echo "ERROR: $CSP_SCRIPT_HASHES_FILE is missing or empty; CSP cannot allow the inline early-start script." >&2
  exit 1
fi
script_hashes=""
set -f
for token in $(cat "$CSP_SCRIPT_HASHES_FILE"); do
  if ! printf '%s' "$token" | grep -Eq "^'sha256-[A-Za-z0-9+/]{43}='$"; then
    echo "ERROR: $CSP_SCRIPT_HASHES_FILE has an invalid CSP hash source: $token" >&2
    exit 1
  fi
  script_hashes="${script_hashes} ${token}"
done
set +f

if [ -n "$PUBLIC_WEB_ORIGIN_VALUE" ]; then
  printf '%s\n' \
    'User-agent: *' \
    'Disallow: /reports' \
    'Disallow: /admin' \
    'Disallow: /me' \
    '' \
    "Sitemap: ${PUBLIC_WEB_ORIGIN_VALUE}/sitemap.xml" \
    > "$ROBOTS_FILE"
fi

# nginx add_header inside a location replaces every server-level add_header,
# so the same snippet is included from the server and from each location.
headers_file=${CARDHUB_SECURITY_HEADERS_FILE:-}
if [ -z "$headers_file" ]; then
  if [ -w /etc/nginx/conf.d ]; then
    headers_file=/etc/nginx/conf.d/security-headers.inc
  else
    echo "ERROR: cannot write /etc/nginx/conf.d/security-headers.inc and CARDHUB_SECURITY_HEADERS_FILE is unset." >&2
    exit 1
  fi
fi

if [ -n "$headers_file" ]; then
  api_origin=$(printf '%s' "$TRPC_URL_VALUE" | sed 's#/trpc$##')
  connect_src="'self' ${api_origin}"
  if [ -n "$SENTRY_DSN_VALUE" ]; then
    sentry_origin=$(printf '%s' "$SENTRY_DSN_VALUE" | sed -E 's#^(https?)://([^@/]+@)?([^/]+).*#\1://\3#')
    connect_src="${connect_src} ${sentry_origin}"
  fi
  if [ -n "$UPLOAD_ORIGIN_VALUE" ]; then
    connect_src="${connect_src} $UPLOAD_ORIGIN_VALUE"
  fi
  csp="default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'${script_hashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src ${connect_src}; form-action 'self'"
  cat > "$headers_file" <<EOF
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()" always;
add_header Content-Security-Policy "${csp}" always;
EOF

  # CH-240: the HTML response tells the browser to open the API connection
  # while the JS bundle downloads. Only `location /` includes this file.
  # Anything other than a plain scheme://host[:port] gets no hint.
  preconnect_file=${CARDHUB_PRECONNECT_HEADERS_FILE:-$(dirname "$headers_file")/api-preconnect.inc}
  preconnect_origin=$(printf '%s' "$TRPC_URL_VALUE" | sed -E 's#^(https?://[^/]+).*#\1#')
  if printf '%s' "$preconnect_origin" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'; then
    printf 'add_header Link "<%s>; rel=preconnect; crossorigin" always;\n' "$preconnect_origin" > "$preconnect_file"
  else
    : > "$preconnect_file"
  fi
fi
