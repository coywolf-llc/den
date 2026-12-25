# create-den

> **Den 0.1.0 is awaiting publication.** Build from [source](https://github.com/coywolf-llc/den#build-and-test-locally) and use test accounts. The npm commands below apply after publication.

Scaffold a new [AT Protocol](https://atproto.com) Personal Data Server (PDS) on Cloudflare Workers. Creates a Den PDS project.

## Usage

```bash
npx @coywolf/create-den@latest
```

This will:

1. Create a new project directory with the PDS template
2. Install dependencies
3. Run the setup wizard to configure your PDS

## Options

```
create-den [name]

Arguments:
  name                Project name (default: my-pds)

Options:
  --package-manager   Package manager to use (npm, yarn, pnpm, bun)
  --skip-install      Skip installing dependencies
  --skip-git          Skip git initialization
  --skip-init         Skip running pds init
  -y, --yes           Accept all defaults (non-interactive)
```

## What's Next

After scaffolding, start the dev server:

```bash
cd pds-worker
npm run dev
```

Your PDS will be running at http://localhost:5173

See the [@coywolf/den documentation](https://github.com/coywolf-llc/den/tree/main/packages/pds) for configuration and deployment instructions.
