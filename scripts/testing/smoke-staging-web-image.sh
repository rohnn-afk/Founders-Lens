#!/usr/bin/env bash
set -euo pipefail
image=${1:?}
sha=${2:?}
test "$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Config.User}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "linux/amd64 1000:1000 $sha"
if docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$image" | grep -Eq '^(CLERK_SECRET_KEY|FL_PUBLIC_DEMO|.*DATABASE_URL)='; then
  exit 1
fi
container=$(docker run -d --network none "$image")
trap 'docker rm -f "$container" >/dev/null' EXIT
docker exec "$container" /nodejs/bin/node -e '
  const assert = require("node:assert/strict");
  (async () => {
    for (let i = 0; i < 40; i++) {
      const live = await fetch("http://127.0.0.1:3000/health/live").catch(() => null);
      if (live?.ok) {
        assert.equal((await fetch("http://127.0.0.1:3000/health/ready")).status, 503);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error("Web container did not start");
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
'
