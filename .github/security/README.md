# Dependency and image checks

Quantara installs the committed uv/pnpm lockfiles. Dependabot proposes weekly
updates to those lockfiles, Docker bases (including the scanner), and pinned
GitHub Actions. Review each PR and verify lockfile, Docker toolchain pins and
integrity hashes together when changing build tools. The configuration does
not automatically approve or merge an update; repository-level Dependabot
security-alert settings are managed separately.

The existing required `backend-dependencies` and `frontend-dependencies`
jobs now also build ARM64 candidate images and scan them for high/critical
vulnerabilities and end-of-life operating systems with the pinned upstream
Trivy scanner. A finding, scan error, or failed build fails the corresponding
job. The original dependency audits still run before the image scan, including
development dependencies. The scanner receives only a read-only image
archive, not the Docker socket or deployment credentials.

This validates CI-built candidates from the same source and pinned bases;
it does not prove the separately rebuilt production image has identical
layers. The deployment gate already requires both job IDs. Do not merge a
failing scan or turn it into a warning just to ship.

## Initial scan findings (2026-12-23)

The first CI scan reported 20 HIGH package findings in Alpine 3.24.4
and 76 HIGH package findings in the Debian 13.8 backend (72 OS, two
global setuptools vendored packages, uv and uvx). These are package/CVE
pairs, not necessarily distinct advisories. Alpine has official fixed
minimum revisions for BusyBox, OpenSSL and libxml2; the frontend image
requires them. uv 0.12.24's upstream Cargo.lock pins quinn-proto 0.11.18
(fix threshold 0.11.15). Global setuptools is not in the backend runtime
lockfile and is removed after the venv is installed, avoiding its two
unused vulnerable vendored libraries.

Debian's stable release has no fixed version listed for the 72 observed
OS package/CVE pairs in the scan (including util-linux, curl, glibc,
SQLite and Kerberos). Keep the backend gate blocking until the distro
ships applicable packages or a separately validated base migration
removes the outstanding vulnerabilities. No ignore entries are added.

References: [Alpine 3.24 security data](https://secdb.alpinelinux.org/v3.24/main.json),
[upstream uv lockfile](https://github.com/astral-sh/uv/blob/0.12.24/Cargo.lock),
[Debian security tracker](https://security-tracker.debian.org/tracker/).

### Alpine backend candidate

The follow-up tests a supported Alpine 3.24 Python 3.11 image instead of
Debian 13 to avoid unfixed base OS vulnerabilities. The official OCI
index is digest-pinned; signed Alpine updates are applied within the
same minor release, and the unchanged uv lockfile is installed without
allowing dependency source builds. The runtime package graph checked
against the lockfile contained compatible musllinux or
platform-independent wheels for CPython 3.11 on ARM64/AMD64.

The security job exercises the built ARM64 image with UID/GID 10001,
the existing curl health tool, uv's no-sync startup, actual numerical
and XML work, bcrypt, SQLite, timezone data, native library imports
and the FastAPI health route using synthetic local configuration and
no network. The existing full Backend CI and exact security scanner
remain required. Do not merge if any fail; if a migration cannot be
validated, return to the Debian candidate and retain the blocking scan.
