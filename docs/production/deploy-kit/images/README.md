# Release packaging

Package one service from a commit on `main`:

    node scripts/ops/release.mjs <api|migrate|photo-backup|staff|resident> <full commit sha>             # dry run
    node scripts/ops/release.mjs <api|migrate|photo-backup|staff|resident> <full commit sha> --confirm   # deploys

The command refuses a commit that is not on `origin/main` or has no successful CI run, and stops below 500 MiB free disk.
A dry run uploads nothing.

Hosting identifiers are not stored in this public repository. The command reads them from
`~/nook-ops/release-settings.json` (or the file named by `NOOK_RELEASE_SETTINGS`):

    {
      "railwayProjectId": "...",
      "vercelOrgId": "...",
      "vercelScope": "...",
      "vercelProjectIds": { "staff": "...", "resident": "..." }
    }

These Dockerfiles are the ones the successful releases used. They live here, not in the repository root, on purpose: a
root `Dockerfile` would be picked up by any service the repository is uploaded to, including the migration job.

This tool only packages and uploads. Backups, migrations order, checks and rollback follow the release runbook. Uploading
`migrate` runs the migrations; run it only as a planned migration step.
