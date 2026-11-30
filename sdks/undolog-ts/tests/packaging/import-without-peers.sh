#!/usr/bin/env bash
# Import the packed package in an empty project, without optional peers.
# Run from sdks/undolog-ts after `npm run build`.
set -euo pipefail

workdir=$(mktemp -d)
trap 'rm -rf -- "${workdir:?}"' EXIT

npm pack --silent --pack-destination "$workdir" >/dev/null
cd "$workdir"
npm init -y >/dev/null
npm install --silent --no-audit --no-fund ./undolog-sdk-*.tgz

for peer in @langchain/core ai mastra openai @modelcontextprotocol/sdk; do
  if [[ -d "node_modules/$peer" ]]; then
    echo "FAIL: optional peer $peer was installed, so this check proves nothing" >&2
    exit 1
  fi
done

# ${entry} is JavaScript, not shell.
# shellcheck disable=SC2016
node --input-type=module -e '
  for (const entry of ["@undolog/sdk", "@undolog/sdk/testing"]) {
    await import(entry);
    console.log(`ESM ok: ${entry}`);
  }
'
# shellcheck disable=SC2016
node -e '
  for (const entry of ["@undolog/sdk", "@undolog/sdk/testing"]) {
    require(entry);
    console.log(`CJS ok: ${entry}`);
  }
'
