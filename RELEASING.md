# Releasing Den under @coywolf

**Publication hold for 0.1.0.** Wait for all five Dwelling feasibility gates and explicit owner approval before creating release tags or publishing any package. Local builds and dry runs can proceed. A merge does not publish a package or deploy a Worker. The first public release needs a separate owner decision. Publishing creates the package under the existing npm scope. No placeholder release is needed.

## Prepare the release

1. All six packages start at `0.1.0`. Use a separate release PR for future versions. Review the pending changesets and changelogs. Keep the historical CIRRUS entries attributed to their authors. Bump `@coywolf/create-den` whenever its embedded PDS version changes. Keep the PDS and provider from the same tested revision.
2. Once the hold is lifted, reconcile any changesets added since preparation and update the publication notices in the README, package guides and documentation. Review the final tarballs again after these changes. Require green `test` and `e2e` checks on that PR.
3. Use a clean checkout of the approved release commit with Node.js 26 and the pnpm version in `package.json`. Confirm that your npm account has publishing rights for `@coywolf` and enable two-factor authentication. Never put credentials in the checkout.

## Rehearse without publishing

Run this in Bash from the repository root. Use `pnpm pack` so local `workspace:*` dependencies become exact npm versions. Inspect each package’s file list, version, license, and dependencies. Check for unexpected files, credentials, or references to unpublished versions.

```bash
set -e
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
pnpm knip
pnpm --filter @coywolf/den test:e2e

out=$(mktemp -d)
packages=(oauth-provider spaces pds create-pds upgrade-pds space-conformance)
for pkg in "${packages[@]}"; do
  mkdir "$out/$pkg"
  pnpm --dir "packages/$pkg" pack --pack-destination "$out/$pkg"
  tar -xOf "$out/$pkg/"*.tgz package/package.json
  npm publish "$out/$pkg/"*.tgz --access public --dry-run --registry=https://registry.npmjs.org/
done
```

The private check app and reference matrix stay private. The standalone server requires the OAuth provider and spaces. The conformance suite is optional.

## Publish only after approval

Repeat the rehearsal on the exact approved release commit. Use the same shell and reviewed tarballs. Sign in with `npm login --registry=https://registry.npmjs.org/`, confirm your username with `npm whoami --registry=https://registry.npmjs.org/` and check that each name and version is available. Stop if a version is taken. Git tags must match the approved source for each package. The updater reads changelogs from tags such as `@coywolf/den@0.1.0`.

For each approved package in the order above, set `pkg` to the directory name and run the following commands one at a time. Confirm each tag and registry result before proceeding to the next package. Never move an existing release tag.

```bash
pkg=oauth-provider
name=$(node -p "require('./packages/$pkg/package.json').name")
version=$(node -p "require('./packages/$pkg/package.json').version")
tag="$name@$version"
git tag -a "$tag" -m "$tag" HEAD
git push origin "refs/tags/$tag"
npm publish "$out/$pkg/"*.tgz --access public --tag latest --registry=https://registry.npmjs.org/
npm view "$tag" version dependencies --registry=https://registry.npmjs.org/
```

After publication, test `npx @coywolf/create-den@latest my-den --yes --skip-init --skip-git` in an empty temporary directory. Check the generated dependencies and run `npx @coywolf/upgrade-den@latest --dry-run` inside the project. Do not deploy as part of the release. Dwelling continues to pin a separately verified Den revision.

See [npm’s scoped package guide](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/).
