#!/bin/sh
# Proves the pilot host on this laptop (ENG-866): the same k3s, manifests and installer as the host, in k3d (k3s in
# Docker), with a local registry for the server image (pinned by digest, as the host's is) and the metadata stand-in
# handing the cluster this machine's gcloud token, and Mailpit (macMail.yaml) keeping the mail it sends. People reach it at
# https://localhost:8443 (a self-signed certificate).
#
#   deploy/pilot/mac.sh up <values file>     make the cluster if missing, push the image built by npm run image:server, install
#   deploy/pilot/mac.sh down                 delete the cluster (its data goes with it)
#
# Needs Docker, k3d and kubectl. The values file starts from deploy/pilot/mac.values.example.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cluster=silo-pilot
registry=silo-pilot-registry
port=5111

case "${1:-}" in
  down)
    k3d cluster delete "$cluster"
    exit 0
    ;;
  up) values=${2:?the values file} ;;
  *) echo "usage: $0 up <values file> | down" >&2; exit 2 ;;
esac

k3d registry list -o json | grep -q "\"k3d-$registry\"" || k3d registry create "$registry" --port "127.0.0.1:$port"
if ! k3d cluster list -o json | grep -q "\"name\":\"$cluster\""; then
  # k3s encrypts Secrets at rest, as on the host; 443 of its load balancer is 8443 here.
  k3d cluster create "$cluster" --servers 1 --agents 0 --registry-use "k3d-$registry:$port" \
    -p "127.0.0.1:8443:443@loadbalancer" --k3s-arg "--secrets-encryption@server:0" --wait
fi

# The image by its digest, pushed where the cluster pulls from.
docker tag silo-server:dev "localhost:$port/silo-server:dev"
docker push "localhost:$port/silo-server:dev" >/dev/null
digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "localhost:$port/silo-server:dev" | grep "localhost:$port/silo-server@" | head -1 | cut -d@ -f2)
image="k3d-$registry:$port/silo-server@$digest"

# The metadata stand-in, if it is not already answering.
project=$(grep '^PILOT_PROJECT=' "$values" | cut -d= -f2)
mport=$(grep '^PILOT_METADATA_PORT=' "$values" | cut -d= -f2)
if ! curl -s -o /dev/null -H 'Metadata-Flavor: Google' "http://127.0.0.1:$mport/"; then
  nohup node "$here/metadataStandIn.mjs" "$mport" "$project" > "${TMPDIR:-/tmp}/silo-pilot-metadata.log" 2>&1 &
  sleep 1
fi

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
grep -v '^SERVER_IMAGE=' "$values" > "$tmp"
echo "SERVER_IMAGE=$image" >> "$tmp"
status=0
node "$here/install.ts" "$tmp" ${3:+--supplied "$3"} || status=$?
# The proof's mail relay (its values name it): Mailpit, which keeps what notify sends. It needs only the cell's CA, so it
# comes up even when a process has not (billing, until its keys are supplied).
if kubectl --context k3d-silo-pilot -n silo get issuer silo-cell-ca >/dev/null 2>&1; then
  kubectl --context k3d-silo-pilot apply -f "$here/macMail.yaml"
  kubectl --context k3d-silo-pilot -n silo rollout status deployment/mail --timeout=180s
fi
echo "Silo: https://localhost:8443   mail it sent: kubectl --context k3d-silo-pilot -n silo port-forward svc/mail 8025"
exit "$status"
