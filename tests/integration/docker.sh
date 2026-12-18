#!/bin/sh
# Each run owns its project and disposable volumes. Never load the repository .env.
set -eu
cd "$(dirname "$0")/../.."
export DB_NAME=ok_integration DB_USER=kounter
export PASSKEY_ORIGIN=https://review.example
compose_test() {
  docker compose --env-file /dev/null -p "$project" -f "$file" -f compose.build.yaml "$@"
}
for file in compose.yml compose.mysql.yml; do
  project="oktest$(openssl rand -hex 8)"
  trap 'compose_test down -v --rmi local --remove-orphans' EXIT
  compose_test up -d --wait --wait-timeout 120 db
  compose_test run --rm --build -T --no-deps -v "$PWD/tests:/app/tests:ro" app node --test tests/integration/docker.test.js
  compose_test down -v --rmi local
  trap - EXIT
done
