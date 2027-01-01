#!/usr/bin/env bash
set -euo pipefail

# Enable data sharing with the Anthropic publisher for a GCP project, which is
# a prerequisite for using gated Claude models (e.g. Fable 5) via Vertex AI.
# Flips PublisherModelConfig.dataSharingEnabledProvider to ANTHROPIC.
#
# Data sharing is configured PER (location, model) via the publisher-model
# endpoint:
#   projects/{p}/locations/{loc}/publishers/anthropic/models/{model}:setPublisherModelConfig
# (The project-level :setPublisherModelConfig method is unusable: its path
#  pattern ^projects/[^/]+$ cannot carry the location its backend requires.)
#
# Safe to re-run: an already-enabled model returns HTTP 409 (ALREADY_EXISTS),
# which this script treats as success.
#
# Usage: ./setup-data-sharing.sh [PROJECT] [LOCATION] [MODEL ...]
#   Defaults: PROJECT=$ANTHROPIC_VERTEX_PROJECT_ID (or landing-zone-demo-341118)
#             LOCATION=$CLOUD_ML_REGION (or global)

PROJECT="${1:-${ANTHROPIC_VERTEX_PROJECT_ID:-landing-zone-demo-341118}}"
LOCATION="${2:-${CLOUD_ML_REGION:-global}}"
shift "$(( $# > 2 ? 2 : $# ))" || true
MODELS=("$@")
if [[ ${#MODELS[@]} -eq 0 ]]; then
  MODELS=(claude-fable-5 claude-opus-4-8 claude-fable-5-1 claude-fable-5-2 claude-sonnet-5-6 claude-opus-5-6)
fi

if [[ ! "${PROJECT}" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "Error: Invalid GCP project ID: ${PROJECT}" >&2
  exit 1
fi

if [[ ! "${LOCATION}" =~ ^(global|[a-z]+-[a-z]+[0-9]+)$ ]]; then
  echo "Error: Invalid Vertex AI location: ${LOCATION}" >&2
  exit 1
fi

for MODEL in "${MODELS[@]}"; do
  if [[ ! "${MODEL}" =~ ^[a-z0-9][a-z0-9._-]*$ ]]; then
    echo "Error: Invalid model ID: ${MODEL}" >&2
    exit 1
  fi
done

# The global location uses the global host; regional locations use a regional host.
if [[ "${LOCATION}" == "global" ]]; then
  HOST="aiplatform.googleapis.com"
else
  HOST="${LOCATION}-aiplatform.googleapis.com"
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to parse API responses but was not found in PATH" >&2
  exit 1
fi

TOKEN="$(gcloud auth application-default print-access-token)"
trap 'unset TOKEN' EXIT

echo "Enabling Anthropic data sharing for project ${PROJECT} @ ${LOCATION}"
for MODEL in "${MODELS[@]}"; do
  url="https://${HOST}/v1beta1/projects/${PROJECT}/locations/${LOCATION}/publishers/anthropic/models/${MODEL}:setPublisherModelConfig"
  code=$(
    curl -sS -o /dev/null -w '%{http_code}' -X POST \
      --config - \
      -H "X-Goog-User-Project: ${PROJECT}" \
      -H "Content-Type: application/json" \
      -d '{"publisherModelConfig":{"dataSharingEnabledProvider":"ANTHROPIC"}}' \
      "${url}" <<EOF
header = "Authorization: Bearer ${TOKEN}"
EOF
  )
  case "${code}" in
    200) echo "  - ${MODEL}: enabled" ;;
    409) echo "  - ${MODEL}: already enabled" ;;
    *)   echo "  - ${MODEL}: FAILED (HTTP ${code})" >&2; exit 1 ;;
  esac
done

echo
echo "Verifying via fetchPublisherModelConfig:"
for MODEL in "${MODELS[@]}"; do
  url="https://${HOST}/v1beta1/projects/${PROJECT}/locations/${LOCATION}/publishers/anthropic/models/${MODEL}:fetchPublisherModelConfig"
  provider=$(
    curl -sS --fail-with-body -X GET \
      --config - \
      -H "X-Goog-User-Project: ${PROJECT}" \
      "${url}" <<EOF \
      | python3 -c "import json,sys;print(json.load(sys.stdin).get('dataSharingEnabledProvider','<unset>'))"
header = "Authorization: Bearer ${TOKEN}"
EOF
  )
  echo "  - ${MODEL}: dataSharingEnabledProvider=${provider}"
  if [[ "${provider}" != "ANTHROPIC" ]]; then
    echo "    WARNING: expected ANTHROPIC" >&2
    exit 1
  fi
done
