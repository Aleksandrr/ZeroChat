#!/bin/sh
# ============================================================================
# ZeroChat frontend container entrypoint
#
# Renders /etc/nginx/templates/default.conf.template (see nginx.conf.template)
# with a normalized BASE_PATH and starts nginx.
#
# BASE_PATH normalization rules:
#   "" | "/"      -> "/"            (root deployment)
#   "zerochat"    -> "/zerochat/"
#   "/zerochat"   -> "/zerochat/"
#   "/zerochat/"  -> "/zerochat/"
#
# For non-root deployments an extra redirect server snippet sends
#   /zerochat -> /zerochat/   (301)
# so users typing the bare path land on the app.
# ============================================================================
set -e

BP="${BASE_PATH:-/}"
case "$BP" in
  ""|"/") BP="/" ;;
  /*/)    ;;
  /*)     BP="$BP/" ;;
  *)      BP="/$BP/" ;;
esac

mkdir -p /etc/nginx/conf.d

if [ "$BP" != "/" ]; then
  BARE="${BP%/}"
  {
    echo "location = $BARE { return 301 $BP; }"
  } > /etc/nginx/conf.d/00-basepath-redirect.conf
else
  : > /etc/nginx/conf.d/00-basepath-redirect.conf
fi

export BASE_PATH="$BP"
envsubst '${BASE_PATH}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/conf.d/default.conf

exec nginx -g 'daemon off;'
