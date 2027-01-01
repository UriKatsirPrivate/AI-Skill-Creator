#!/usr/bin/env bash
# Deploy AI Skill Creator to Cloud Run (build -> push -> deploy) and publish
# firestore.rules to the configured Firestore database.
#
# cloudbuild.yaml's substitutions default to a literal "PROJECT_ID" placeholder
# for _RUN_SA_EMAIL -- omitting --substitutions submits a build that tries to
# deploy-as a service account literally named "ai-skill-creator-run@PROJECT_ID...."
# and fails at the deploy step. This script derives it from the current project
# instead.
#
# Environment variables (all optional):
#   AISKILL_PROJECT          GCP project ID (default: active gcloud project)
#   AISKILL_REGION           Cloud Run region (default: us-west1)
#   AISKILL_SERVICE          Cloud Run service name (default: ai-skill-creator)
#   AISKILL_VERTEX_LOCATION  Vertex AI location (default: global)
#   AISKILL_FIRESTORE_DB     Firestore database ID (default: firebase-applet-config.json)
#
# Usage:
#   deploy/deploy.sh
#   AISKILL_REGION=us-central1 deploy/deploy.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="${AISKILL_PROJECT:-$(gcloud config get-value project)}"
REGION="${AISKILL_REGION:-us-west1}"
SERVICE="${AISKILL_SERVICE:-ai-skill-creator}"
GOOGLE_CLOUD_LOCATION="${AISKILL_VERTEX_LOCATION:-global}"
RUN_SA_EMAIL="ai-skill-creator-run@${PROJECT}.iam.gserviceaccount.com"

for pair in \
  "PROJECT:$PROJECT:^[a-z][a-z0-9-]{4,28}[a-z0-9]$" \
  "REGION:$REGION:^[a-z]+-[a-z]+[0-9]$" \
  "SERVICE:$SERVICE:^[a-z][a-z0-9-]{0,62}$" \
  "GOOGLE_CLOUD_LOCATION:$GOOGLE_CLOUD_LOCATION:^(global|[a-z]+-[a-z]+[0-9])$"; do
  name="${pair%%:*}"
  rest="${pair#*:}"
  val="${rest%%:*}"
  pattern="${rest#*:}"
  if [[ ! "$val" =~ $pattern ]]; then
    echo "Error: Invalid $name value: $val" >&2
    exit 1
  fi
done

echo "  PROJECT=$PROJECT REGION=$REGION SERVICE=$SERVICE"
echo "  RUN_SA_EMAIL=$RUN_SA_EMAIL"
echo "  GOOGLE_CLOUD_LOCATION=$GOOGLE_CLOUD_LOCATION"

"$REPO_ROOT/deploy/deploy-firestore-rules.sh"

gcloud builds submit "$REPO_ROOT" \
  --config "$REPO_ROOT/deploy/cloudbuild.yaml" \
  --substitutions="_REGION=$REGION,\
_SERVICE=$SERVICE,\
_RUN_SA_EMAIL=$RUN_SA_EMAIL,\
_GOOGLE_CLOUD_LOCATION=$GOOGLE_CLOUD_LOCATION"

read -r REVISION SERVICE_URL < <(
  gcloud run services describe "$SERVICE" --region="$REGION" \
    --format='value(status.latestReadyRevisionName,status.url)'
)
echo "== New revision =="
echo "$REVISION"
echo "== Service URL =="
echo "$SERVICE_URL"
