# Den

Den is a fork of [Cirrus](https://github.com/ascorbic/cirrus), a personal data server (PDS) for the AT Protocol on Cloudflare Workers, written by Matt Kane and the Cirrus contributors. Den keeps the MIT license of Cirrus.

Den exists because [Dwelling](https://github.com/coywolf-llc/dwelling) needs a set of corrections to Cirrus before it can depend on it. Each correction is also sent to Cirrus as a pull request.

## Rules for this fork

- The `main` branch started from upstream commit `758b7bd`, which contains the `@getcirrus/pds` 0.20.2 release (`d178fef`).
- Each correction is one commit with its own test.
- Each correction is offered upstream. The table below records the link and the status.
- Dwelling-only behavior stays outside the Cirrus files where that is possible.
- An upstream release must merge in at most one working day with all tests green.
- No hostnames, keys or test data from an installation go into this repository.

## Corrections

| Correction | Commit | Upstream pull request | Status |
| --- | --- | --- | --- |
| (none yet) | | | |
