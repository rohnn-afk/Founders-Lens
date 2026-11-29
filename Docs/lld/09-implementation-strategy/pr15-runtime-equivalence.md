# PR #15 staging runtime equivalence review

Reviewed 2026-11-29. Approval pending; this record does not change the security policy.

- Candidate: `42c201a`, runtime source fingerprint `044c01fb6b8c2c4e54c2820ec2ccf83578c623e3ece40d5e550f1bd1edecc469`.
- Existing scope: read-only staging API, linux/amd64; never production. Existing expiry: **2026-12-25T12:32:47Z**.
- Existing reviewed artifact: `sha256:c03d923a6366c7cf1c01a2ac9b4b8d094cc49754351ddada0975652184215d8c`.

## Evidence

CI run `46244486698` built and smoke-tested the candidate successfully. Application, Swagger, public-demo, disposable infrastructure, secret and dependency checks passed. Trivy reported exactly two blocking highs, zero criticals and zero secret matches: CVE-2026-107494 and CVE-2026-124709 in libssl3t64 `3.5.9-1~deb13u1`, with no fixed Debian version reported.

A local candidate rebuild confirmed Node `24.22.3`, embedded OpenSSL `3.5.9`, and libssl3t64 `3.5.9-1~deb13u1`. SHA-256 values exactly match the approved policy, in Node/libssl/libcrypto order:

```text
a7ec1b37e6ff9d187e4198c5b6df9a4eb1c74dd31804fb3bac55cc4ceca1ac01
a890bcf10b78b752135a035809a10792330ff9b9c2ae3bb2239d7a08a5a6610b
a4e00ad0bb09d820ba5c41672567e965d4ca03153f7842751ef243355a569805
```

The Dockerfile retains the exact approved Node and Distroless pins and zstd correction. Cosign verification of Distroless digest `a10bdce4a54ae11746dd88386f9860c1d178d137b56166a620898ba1bf6001cd` succeeded for `keyless@distroless.iam.gserviceaccount.com`, issuer `https://accounts.google.com`, including certificate, claims and transparency checks. The current mutable Distroless tag resolves to another digest; changing that tag alone is not evidence of an OpenSSL fix.

Docker Scout 1.28.0 indexed 123 packages in the local rebuild and reported zero high/critical findings. This disagrees with Trivy; Trivy remains blocking. The local rebuild is supporting binary evidence, not a replacement for the CI release artifact or authorization to publish it.

The lockfile, Clerk/security modules and staging configuration are unchanged from staging. Staging composition changes only the imported CORS helper name/path; it still mounts reads with writes disabled. Express uses HTTP/TCP; PostgreSQL TLS and Clerk HTTPS/JWT verification do not enable QUIC. No DANE, caller-supplied PEM stack or CMS operation was introduced. Prisma uses the PostgreSQL JS driver. Static path inspection supports unchanged exposure; it does not prove the installed vulnerabilities harmless.

## Patch availability and decision

Debian lists both Trixie findings as vulnerable/postponed with no fixed package. OpenSSL advisories say fixes are committed upstream and releases are scheduled for December 1, 2026, including 3.5.10. Do not compile an unreviewed OpenSSL overlay or downgrade the runtime merely to clear the scan. Recheck supported Debian/Node releases when those fixes ship, rebuild and rescan.

Sources: [Debian CVE-2026-107494](https://security-tracker.debian.org/tracker/CVE-2026-107494), [Debian CVE-2026-124709](https://security-tracker.debian.org/tracker/CVE-2026-124709), [OpenSSL November 24 advisory](https://openssl-library.org/news/secadv/20261124.txt), [OpenSSL November 17 advisory](https://openssl-library.org/news/secadv/20261117.txt).

Request explicit staging-only equivalence approval for the exact fingerprint above under the existing five-finding scope and unchanged expiry. Critical findings, unexpected highs, package/binary changes and newly available fixes must continue blocking. No policy entry has been added and no exception has been extended.
