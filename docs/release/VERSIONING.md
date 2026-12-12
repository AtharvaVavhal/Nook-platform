# Versioning and releases

Nook has one version number for the whole product, in [Semantic Versioning](https://semver.org) form: `vMAJOR.MINOR.PATCH`.
The first release is `v2.5.0` (development name V2.5c). Published versions are listed under
[GitHub Releases](https://github.com/AtharvaVavhal/Nook-platform/releases).

## Which number to raise

| Raise | When                                                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------- |
| MAJOR | A change breaks compatibility: an API contract existing clients rely on, or a migration the previous API cannot run on |
| MINOR | New features, or any database migration that the previous API can still run on                                         |
| PATCH | Bug and security fixes only, with no migration                                                                         |

Raising MAJOR or MINOR resets the numbers to its right to zero. Version numbers no longer follow milestone names: the
next feature release is `v2.6.0`, whatever its milestone is called.

## Rules

- Release only what is running in production. Deploy and verify first, then tag.
- Tag the `main` commit the production API was built from. If another component runs an older commit, list it in the
  notes and confirm its code has not changed since.
- Never move, delete or reuse a published tag. Correct a mistake with a new PATCH release.
- Changes that are not deployed, such as documentation or tests, get no release of their own.
- The Git tag is the source of truth. The `version` fields in `package.json` are not used.
- Tagging and publishing a release deploys nothing.

## Publishing

```sh
git tag -a vX.Y.Z <full commit id> -m "Nook vX.Y.Z"
git push origin refs/tags/vX.Y.Z
gh release create vX.Y.Z --verify-tag --title "Nook vX.Y.Z" --notes-file <notes.md>
```

## Release notes

Use these headings: Features (and what is new), Security, Database (total migration count and new migrations),
Compatibility, Deployed components (commit for each and how it was confirmed), Known limitations.

The repository is public. Leave out secrets, credentials, hosting account or deployment identifiers, customer names,
resident data and production record counts, and do not describe an unfixed weakness in exploitable detail.
