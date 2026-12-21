## Den source comparison · 2026-12-21 UTC

Rehearsed an upgrade from `@getcirrus/pds@0.20.1` to `@getcirrus/pds@0.20.2` locally. Replayed the seven Den commits through `195d134` on `0b6c907`, merged `d178fef` without conflicts and compared all packages and the lockfile with the candidate. No differences were found. Installation, build, checks, 976 workspace tests and Knip finished within 58 seconds including worktree setup (04:22:25–04:23:23 UTC). The PDS entry digest matched both builds. The run used a warm dependency cache. It does not predict merge time for the next release.

The workspace includes a five-case spaces comparison with the reference server. Full independent repository migration, browser interoperability and multi-account isolation still need separate test coverage. Keep trial data, deployments and credentials outside the public repository. See [the fork log](../../FORK.md) for the source and changes.

Run the comparison again on each upstream release. Use an isolated branch, record conflicts, compare the resulting packages and run the full suite. Record time from starting the merge through green tests, including resolutions. Block promotion if it exceeds one working day.

## Sign-in and service requests · 2026-12-21 UTC

The candidate at `8067bd7` is 11 commits ahead of `758b7bd`. Its PDS entry has SHA-256 `f1a29d6083590ebe95254519e1ed42b51cb0eb458dd1b7ea6af5d0ffab22797f`. The lockfile is unchanged. The workspace build, package checks, 981 tests and Knip passed locally. A separate `tsc --noEmit -p test/tsconfig.json` under `packages/pds` reported the same 46 diagnostics as the source comparison at `dc0c9b9` when matched by file, code and message. Track those separately from the package checks.

Tests use synthetic clients. They cover the issuer's revocation endpoint, anonymous and authenticated service requests, redirect handling, concurrent decisions in both stores and interruption during code persistence. A custom OAuth store must implement atomic `consumePAR` before adopting this version. Confirm sign-in and sign-out with an independent client before release.
