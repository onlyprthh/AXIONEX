#!/usr/bin/env bash
# Redundant keep-awake for the tv-relay-server via cron-job.org (optional).
#
# The GitHub Actions workflow (.github/workflows/keep-relay-awake.yml) is the
# primary pinger. This script adds the same 14-minute /health ping on
# cron-job.org as a backup, in case GitHub Actions is ever paused.
#
# Usage:
#   CRONJOB_API_KEY=... ./scripts/setup-cronjob-org.sh [RELAY_URL]
#   ./scripts/setup-cronjob-org.sh --api-key "$KEY" https://<service>.onrender.com
#
# RELAY_URL defaults to the TV_RELAY_URL env var. No API key is stored in
# this script — it is only read from CRONJOB_API_KEY or --api-key.
# Get a key at https://cron-job.org/en/members/api/ (free account).
set -euo pipefail

API_KEY="${CRONJOB_API_KEY:-}"
RELAY_URL="${TV_RELAY_URL:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --api-key) API_KEY="${2:-}"; shift 2 ;;
    --api-key=*) API_KEY="${1#--api-key=}"; shift ;;
    *) RELAY_URL="$1"; shift ;;
  esac
done

if [ -z "$API_KEY" ]; then
  echo "error: set CRONJOB_API_KEY or pass --api-key <key>" >&2
  exit 1
fi
if [ -z "$RELAY_URL" ]; then
  echo "error: pass the relay URL, e.g. ./scripts/setup-cronjob-org.sh https://<service>.onrender.com" >&2
  exit 1
fi

# Strip any trailing slash so /health is appended cleanly.
RELAY_URL="${RELAY_URL%/}"

curl -fsSL -X POST "https://api.cron-job.org/jobs" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "Content-Type: application/json" \
  -d "$(cat <<JSON
{
  "job": {
    "url": "${RELAY_URL}/health",
    "enabled": true,
    "saveResponses": false,
    "requestMethod": 0,
    "requestTimeout": 30,
    "title": "tv-relay-server keep-awake",
    "schedule": {
      "timezone": "Asia/Kolkata",
      "hours": [-1],
      "mdays": [-1],
      "minutes": [0, 14, 28, 42, 56],
      "months": [-1],
      "wdays": [-1]
    }
  }
}
JSON
)"
echo
echo "cron-job.org job created for ${RELAY_URL}/health (every 14 minutes)."
