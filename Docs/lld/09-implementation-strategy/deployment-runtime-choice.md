# Deployment runtime simplification

Reviewed 2026-11-29. Local validation only; no release approval or exception change.

Use upstream Distroless Node 24, pinned to index digest `675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121`. Its signature verified against `keyless@distroless.iam.gserviceaccount.com`, issuer `https://accounts.google.com`. Retain the pinned official Node slim builder and non-root UID 1000 runtime.

Both candidates compiled the same API and started. Initial equal-dependency builds measured 823,151,540 bytes for Node slim and 703,208,251 for Distroless; the first workspace install retained root build tools in both candidates. After excluding root development requirements with supported `npm pkg delete devDependencies` and `npm ci --workspace` options, the selected Distroless image measured 385,789,776 bytes unpacked. The committed lockfile is never rewritten. Final slim size was not remeasured; the initial comparison is not a production footprint claim.

The pinned slim candidate's scan contained 57 high/critical package findings, including its bundled package-manager dependencies and unfixed zstd. The final Distroless scan contains two highs in libssl3t64 `3.5.9-1~deb13u1`, zero criticals and no secret findings. Scout 1.28.0 indexed 126 packages and reported zero vulnerabilities; Trivy remains authoritative for blocking. The upstream base includes libzstd1 `1.5.7+dfsg-1+deb13u1`, so the security overlay is superseded. Node remains 24.22.3 with embedded OpenSSL 3.5.9; changing the base does not fix its embedded OpenSSL.

The selected container passes the existing smoke test: startup denial with incomplete staging settings, non-root metadata, CA bundle, Prisma Client/adapter loading, no build tools, health/docs routes and unavailable unconfigured workspace. Existing staging TLS/auth/renewal/deployment regressions pass. No hosted database or authenticated hosted smoke test was run. Startup was successful for both candidates; no controlled latency benchmark was performed.

The Dockerfile now has standard workspace/build/dependencies/runtime stages. It removes manual lockfile surgery, copied Node and CA files, apt installation and the zstd extraction/metadata overlay. npm and Docker weekly update coverage complements existing Actions updates. Existing image artifact promotion, scanner gates and rollback remain. No CI scan is removed: the promotion rescan detects advisory changes after the initial build.

References: [official Node images](https://github.com/nodejs/docker-node), [upstream Distroless Node](https://github.com/GoogleContainerTools/distroless/blob/main/nodejs/README.md). The two OpenSSL findings and the changed runtime provenance/fingerprint still require release review under the existing policy; no equivalence is inferred from the previous artifact.
