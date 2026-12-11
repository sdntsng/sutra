# Contributing

Thanks for helping with Sutra.

## Branches

| Branch | Role |
|--------|------|
| `dev` | Staging. Open PRs here by default |
| `main` | Releases |

Do not push directly to `main` unless cutting a release.

## Setup

```bash
git clone https://github.com/sdntsng/sutra.git
cd sutra
npm install
npm test
```

Node 22 or later. `npm test` builds both packages, runs the engine tests and drives the real MCP server over stdio. It runs on macOS and Linux and needs neither the Mac app nor Ollama.

Mac app (needs full Xcode, not only the Command Line Tools):

```bash
cd apps/mac
./Scripts/build-app.sh
open Sutra.app
```

## Two implementations, one database

The Swift app and the Node engine read and write the same SQLite file. Three things are written twice and must stay in step:

| What | Node | Swift |
| --- | --- | --- |
| Schema and migrations | `packages/memory/src/schema.ts` | `MemoryStore.migrate()` |
| Open-loop rules and task ids | `packages/memory/src/open-tasks.ts` | `OpenLoopDetector.swift` |
| Keyword search | `packages/memory/src/search.ts` | `MemoryStore.search()` |

A schema change needs a `user_version` bump and a migration on both sides.

## Pull requests

1. Branch from `dev`
2. One concern per PR
3. `npm test` and `npm run typecheck` pass. Add a test for behaviour you change
4. If you touch capture, say what it means for privacy: what new data is read, stored or exposed

## Releasing

1. Bump the version in the three `package.json` files, `packages/mcp/server.json` and `apps/mac/Resources/Info.plist`. Update `CHANGELOG.md`.
2. Merge `dev` into `main`, then tag: `git tag v0.2.0 && git push origin v0.2.0`.
3. The release workflow builds `Sutra.zip`, attaches it to the GitHub release, and publishes the npm packages if the `NPM_TOKEN` secret is set.

## Code of conduct

Be respectful. This project captures personal screen context, so treat privacy and security reports seriously (see [SECURITY.md](SECURITY.md)).
