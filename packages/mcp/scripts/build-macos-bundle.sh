#!/usr/bin/env bash
set -euo pipefail

# Run on Apple Silicon after building the workspaces and installing runtime dependencies.
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]]
executable="$(node -p process.execPath)"
version="$(node -p 'require("./packages/mcp/package.json").version')"
stage="$(mktemp -d)"
test_data="$(mktemp -d)"
trap 'rm -rf "$stage" "$test_data"' EXIT

mkdir -p "$stage/server/dist" "$stage/server/node_modules/sutra-memory/dist"
cp packages/mcp/package.json "$stage/server/"
cp packages/memory/package.json "$stage/server/node_modules/sutra-memory/"
cp packages/mcp/dist/*.js "$stage/server/dist/"
cp packages/memory/dist/*.js "$stage/server/node_modules/sutra-memory/dist/"
for dependency in node_modules/*; do
  case "${dependency##*/}" in sutra-mcp|sutra-memory) continue ;; esac
  cp -R "$dependency" "$stage/server/node_modules/"
done
cp "$executable" "$stage/server/node"
cp "$(dirname "$(dirname "$executable")")/LICENSE" "$stage/server/NODE-LICENSE"
cp LICENSE "$stage/"

node --input-type=module - "$stage" "$version" <<'NODE'
import fs from "node:fs";
const [stage, version] = process.argv.slice(2);
const manifest = {
  manifest_version: "0.3",
  name: "sutra-mcp",
  display_name: "Sutra (Apple Silicon)",
  version,
  description: "Search your local Sutra capture history and list follow-ups on Apple Silicon Macs.",
  author: { name: "Siddhant Singh", url: "https://github.com/sdntsng" },
  homepage: "https://sdntsng.github.io/sutra/",
  repository: { type: "git", url: "https://github.com/sdntsng/sutra" },
  license: "MIT",
  server: {
    type: "binary",
    entry_point: "server/node",
    mcp_config: {
      command: "${__dirname}/server/node",
      args: ["${__dirname}/server/dist/index.js"],
    },
  },
  compatibility: { platforms: ["darwin"] },
};
fs.writeFileSync(`${stage}/manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
NODE

export SUTRA_DATA_DIR="$test_data"
bundle="$PWD/sutra-mcp-macos-arm64.mcpb"
npx --yes --package @anthropic-ai/mcpb@2.1.2 mcpb pack "$stage" "$bundle"
unpacked="$test_data/unpacked"
unzip -q "$bundle" -d "$unpacked"
"$unpacked/server/node" "$unpacked/server/dist/index.js" seed-demo
node --input-type=module - "$unpacked" <<'NODE'
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const root = process.argv[2];
const client = new Client({ name: "sutra-bundle-check", version: "1.0.0" });
try {
  await client.connect(new StdioClientTransport({
    command: `${root}/server/node`,
    args: [`${root}/server/dist/index.js`],
    env: { SUTRA_DATA_DIR: process.env.SUTRA_DATA_DIR },
  }));
  const { tools } = await client.listTools();
  assert.ok(tools.some(({ name }) => name === "search_memory"));
  const result = await client.callTool({ name: "search_memory", arguments: { query: "pricing deck" } });
  assert.equal(result.isError ?? false, false);
  assert.match(JSON.stringify(result.content), /pricing deck/i);
  console.log("The unpacked macOS extension starts and returns a demo result over MCP.");
} finally {
  await client.close();
}
NODE
