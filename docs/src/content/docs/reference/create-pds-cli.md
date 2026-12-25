---
title: create-den CLI
description: Flags and behaviour of the create-den scaffolder.
---

> **Den 0.1.0 is awaiting publication.** Build from [source](https://github.com/coywolf-llc/den#build-and-test-locally) and use test accounts. The npm commands below apply after publication.

`create-den` scaffolds a new Den PDS project. Its npm package is `@coywolf/create-den`.

## Invoke

```bash
npx @coywolf/create-den@latest [project-directory] [flags]
```

The optional `project-directory` argument sets the folder name. If omitted, the scaffolder prompts.

## What it does

1. Prompts for the project folder name, package manager, and whether to initialise a git repository.
2. Copies the `pds-worker` template into the folder.
3. Renames `gitignore` to `.gitignore` and substitutes template variables (`{{name}}`, `{{pdsVersion}}`).
4. Installs dependencies using the chosen package manager.
5. Runs `pds init` to start the setup wizard.

The generated project includes:

- `package.json` with scripts for `dev`, `deploy`, and `pds`.
- `wrangler.jsonc` with the Durable Object binding, R2 bucket, and Vars pre-configured.
- `.env.example` template for secrets.
- `vite.config.ts` for local dev.
- `src/index.ts` that re-exports the `@coywolf/den` Worker.
- A starter `README.md`.

## Flags

| Flag | Effect |
|---|---|
| `--package-manager <pm>`, `--pm <pm>` | Choose `pnpm`, `npm`, `yarn`, or `bun` without prompting. |
| `--skip-install` | Skip the dependency install step. |
| `--skip-git` | Skip `git init`. |
| `--skip-init` | Skip running `pds init` at the end. The project is scaffolded but not configured. |
| `--yes`, `-y` | Accept all defaults. Non-interactive. |

Example for a fully unattended scaffold:

```bash
npx @coywolf/create-den@latest my-pds --yes --pm pnpm --skip-init
```

`--skip-init` is useful in scripted setups that handle the wizard separately.

## After scaffolding

The generated project is a regular Cloudflare Workers project that depends on `@coywolf/den`. All ongoing operations use the `pds` CLI from inside the generated project — see [pds CLI](/reference/pds-cli/).
