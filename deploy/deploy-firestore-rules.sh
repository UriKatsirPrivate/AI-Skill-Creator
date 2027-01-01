#!/usr/bin/env bash
# Publish firestore.rules to the configured Cloud Firestore database via the
# Firebase Rules REST API (no firebase-tools CLI required).
#
# Environment variables (all optional):
#   AISKILL_PROJECT       GCP project ID (default: firebase-applet-config.json projectId, then active gcloud project)
#   AISKILL_FIRESTORE_DB  Firestore database ID (default: firebase-applet-config.json firestoreDatabaseId, then "(default)")
#
# Usage:
#   deploy/deploy-firestore-rules.sh
#   AISKILL_PROJECT=my-proj AISKILL_FIRESTORE_DB='(default)' deploy/deploy-firestore-rules.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RULES_FILE="$REPO_ROOT/firestore.rules"
CONFIG_FILE="$REPO_ROOT/firebase-applet-config.json"

if [[ ! -f "$RULES_FILE" ]]; then
  echo "Error: $RULES_FILE not found" >&2
  exit 1
fi

DEFAULT_PROJECT=""
DEFAULT_DB=""
if [[ -f "$CONFIG_FILE" ]]; then
  {
    IFS= read -r DEFAULT_PROJECT || true
    IFS= read -r DEFAULT_DB || true
  } < <(
    python3 - "$CONFIG_FILE" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    cfg = json.load(f)
print(cfg.get("projectId") or "")
print(cfg.get("firestoreDatabaseId") or "")
PY
  )
fi

PROJECT="${AISKILL_PROJECT:-${DEFAULT_PROJECT:-$(gcloud config get-value project)}}"
DATABASE="${AISKILL_FIRESTORE_DB:-${DEFAULT_DB:-(default)}}"

if [[ ! "$PROJECT" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "Error: Invalid GCP project ID: $PROJECT" >&2
  exit 1
fi

if [[ ! "$DATABASE" =~ ^(\(default\)|[a-z][a-z0-9-]{3,62})$ ]]; then
  echo "Error: Invalid Firestore database ID: $DATABASE" >&2
  exit 1
fi

TOKEN="$(gcloud auth print-access-token)"
trap 'unset TOKEN' EXIT

echo "Publishing $RULES_FILE -> projects/$PROJECT/databases/$DATABASE"

PAYLOAD="$(python3 - "$RULES_FILE" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    content = f.read()
print(json.dumps({
    "source": {
        "files": [{"name": "firestore.rules", "content": content}]
    }
}))
PY
)"

CREATE_RESP="$(
  curl -sS --fail-with-body -X POST \
    --config - \
    -H "X-Goog-User-Project: ${PROJECT}" \
    -H "Content-Type: application/json" \
    -d "$PAYLOAD" \
    "https://firebaserules.googleapis.com/v1/projects/${PROJECT}/rulesets" <<EOF
header = "Authorization: Bearer ${TOKEN}"
EOF
)"

RULESET_NAME="$(python3 -c "import json,sys; print(json.load(sys.stdin)['name'])" <<< "$CREATE_RESP")"
echo "  Created ruleset: $RULESET_NAME"

if [[ "$DATABASE" == "(default)" ]]; then
  RELEASE_NAME="projects/${PROJECT}/releases/cloud.firestore"
else
  RELEASE_NAME="projects/${PROJECT}/releases/cloud.firestore/${DATABASE}"
fi

RELEASE_PAYLOAD="$(python3 - "$RELEASE_NAME" "$RULESET_NAME" <<'PY'
import json, sys
print(json.dumps({
    "release": {
        "name": sys.argv[1],
        "rulesetName": sys.argv[2],
    }
}))
PY
)"

PATCH_RESP="$(
  curl -sS --fail-with-body -X PATCH \
    --config - \
    -H "X-Goog-User-Project: ${PROJECT}" \
    -H "Content-Type: application/json" \
    -d "$RELEASE_PAYLOAD" \
    "https://firebaserules.googleapis.com/v1/${RELEASE_NAME}" <<EOF
header = "Authorization: Bearer ${TOKEN}"
EOF
)"

LIVE_RULESET="$(python3 -c "import json,sys; print(json.load(sys.stdin)['rulesetName'])" <<< "$PATCH_RESP")"
if [[ "$LIVE_RULESET" != "$RULESET_NAME" ]]; then
  echo "Error: Live release ruleset mismatch ($LIVE_RULESET != $RULESET_NAME)" >&2
  exit 1
fi

echo "  Released: $RELEASE_NAME -> $LIVE_RULESET"
