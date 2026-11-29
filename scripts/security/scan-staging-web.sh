#!/usr/bin/env bash
set -euo pipefail
image=${1:-founders-lens-web:ci}
scan_config=$(mktemp -d)
trap 'rm -rf -- "$scan_config"' EXIT
node scripts/security/prepare-web-secret-scan.mjs "$image" "$scan_config/web-secret-config.yaml"
docker run --rm -v "$PWD/release:/release" -v "$scan_config:/scan-config:ro" \
  aquasec/trivy:0.70.0@sha256:be1190afcb28352bfddc4ddeb71470835d16462af68d310f9f4bca710961a41e \
  image --input /release/web.tar --scanners vuln,secret --image-config-scanners secret \
  --secret-config /scan-config/web-secret-config.yaml \
  --format json --output /release/web-scan.json
config=$(tar -xOf release/web.tar manifest.json | jq -er 'if length == 1 then .[0].Config else error("Expected one archived image") end')
config_digest="sha256:$(tar -xOf release/web.tar "$config" | sha256sum | cut -d ' ' -f 1)"
jq -e --arg digest "$config_digest" '
  .SchemaVersion == 2 and (.Results | any(.Class == "os-pkgs" and .Type == "debian"))
  and .Metadata.ImageID == $digest
  and (.Results | any(.Class == "lang-pkgs" and .Type == "node-pkg"))
  and (.Results | all(((.Secrets // []) | length == 0)
    and ((.Vulnerabilities // []) | all(.Severity != "HIGH" and .Severity != "CRITICAL"))))
' release/web-scan.json
