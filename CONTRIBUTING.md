# Contributing

Thanks for helping with Sutrana.

## Branches

| Branch | Role |
|--------|------|
| `dev` | Staging — open PRs here by default |
| `main` | Production / releases |

Do not push directly to `main` unless cutting a release.

## Setup

```bash
git clone https://github.com/sdntsng/sutrana.git
cd sutrana
npm install
npm run build
npm run typecheck
```

Mac app (requires full Xcode, not only Command Line Tools):

```bash
cd apps/mac
./Scripts/build-app.sh
open Sutrana.app
```

See [docs/claude-desktop.md](docs/claude-desktop.md) and [docs/cursor.md](docs/cursor.md) for MCP clients.

## Pull requests

1. Branch from `dev`
2. Keep changes focused (one concern per PR)
3. Ensure `npm run build` and `npm run typecheck` pass
4. Describe privacy/capture impact if touching the Mac agent

## Code of conduct

Be respectful. This project captures personal screen context — treat privacy and security reports seriously (see [SECURITY.md](SECURITY.md)).
