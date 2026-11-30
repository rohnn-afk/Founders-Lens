#!/usr/bin/env bash
set -euo pipefail
keyring=$(mktemp -d)
trap 'rm -rf -- "$keyring"' EXIT
export GNUPGHOME="$keyring"
for report in api web; do
  input=release/scan.json
  if [[ "$report" == web ]]; then input=release/web-scan.json; fi
  [[ -f "$input" ]] || continue
  : "${REPORT_PUBLIC_KEY:?Set FL_SCAN_REPORT_PUBLIC_KEY to the evidence reader public OpenPGP key}"
  printf '%s\n' "$REPORT_PUBLIC_KEY" > "$keyring/recipient.asc"
  gpg --batch --output "release/$report-report.gpg" --recipient-file "$keyring/recipient.asc" --encrypt "$input"
done
