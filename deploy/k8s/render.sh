#!/bin/sh
# Renders a cell's manifests: an overlay, with its placeholders filled from the cell's values.
#   deploy/k8s/render.sh gke-public cell.env > cell.yaml
# cell.env holds one NAME=value a line, from deploy/gcp/cell's outputs (terraform output -json cell, edge):
#   PH_CELL_ID, PH_CELL_KIND, PH_RESIDENCY, PH_PROJECT_ID, PH_GATEWAY_HOST, PH_KMS_IMPORT_KEY_URI, PH_KMS_DIRECTORY_KEY_URI, PH_CELL_NETWORKS,
#   PH_AGENT_ADDRESS; gke-private adds PH_CUSTOMER_PROJECT; on-site adds PH_REGISTRY and PH_STORAGE_CLASS.
# It refuses to print anything while a placeholder is left unfilled.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
overlay=$1
values=$2
out=$(kubectl kustomize "$here/overlays/$overlay")
while IFS='=' read -r name value || [ -n "$name" ]; do
  case "$name" in ''|'#'*) continue ;; esac
  out=$(printf '%s' "$out" | NAME="$name" VALUE="$value" perl -pe 's/\Q$ENV{NAME}\E/$ENV{VALUE}/g')
done < "$values"
left=$(printf '%s' "$out" | grep -o 'PH_[A-Z_]*' | sort -u || true)
if [ -n "$left" ]; then
  echo "Not filled: $left" >&2
  exit 1
fi
printf '%s\n' "$out"
