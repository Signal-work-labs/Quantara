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
