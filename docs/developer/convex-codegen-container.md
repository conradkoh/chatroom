# Convex Codegen in a Container

`pnpm codegen` and the pre-commit hook run Convex codegen in a Docker container by default. The recipe bundles a self-hosted Convex backend and writes the generated bindings back to the repository.

## How codegen chooses a path

The codegen command runs one of three paths:

1. **Container**: `docker info` succeeds. The command runs `docker compose run --rm --build codegen` from the repository root.
2. **Host**: Docker is unreachable and a deployment selection exists. The command runs the turbo backend codegen task on the host.
3. **Skip**: Docker is unreachable and no deployment selection exists. The command prints one warning line and exits 0 so the commit continues.

Inside the container Docker is unavailable and the entrypoint exports the self-hosted selection. The container therefore takes the host path and does not start a second container.

## Why codegen needs a deployment selection

The host path runs the turbo `codegen` task. Turborepo runs the `codegen` task in strict env mode. Strict mode removes process environment variables that `turbo.json` does not declare in `passThroughEnv`. The `codegen` task passes the Convex selection names through to the Convex CLI.

The Convex CLI selects a deployment from one of these inputs:

- `CONVEX_DEPLOY_KEY` for a managed Convex Cloud deployment.
- `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` together for a self-hosted deployment.
- `CONVEX_DEPLOYMENT` for a configured local or Cloud project.

`CONVEX_URL` alone does not select a deployment. The Convex CLI reports `No CONVEX_DEPLOYMENT set`.

## Run codegen in the container

Prerequisite: Docker with the Compose plugin.

From the repository root, run:

```bash
docker compose run --rm --build codegen
```

The automatic container path runs this same command. The recipe performs these steps:

1. Builds the codegen image from `docker/codegen.Dockerfile` with the root and backend dependencies.
2. Starts `ghcr.io/convex/convex-backend` and waits for `GET /version`.
3. Generates an admin key from the shared `convex-data` volume and runs `pnpm codegen`.

The codegen container writes `services/backend/convex/_generated/` to the host working tree. It does not publish backend ports to the host.

The image copies the repository at build time. Use `--build` after you change `convex/` inputs or package manifests. The automatic path always passes `--build`.

## Clean up

Stop the backend container:

```bash
docker compose down
```

Add `-v` to remove the backend data volume. The next run generates a new instance secret and admin key.

## Fall back to the host environment

Set a deployment selection in the process environment. The host path runs only when Docker is unreachable. For a self-hosted backend:

```bash
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="<admin key>"
pnpm codegen
```

Do not set `CONVEX_DEPLOYMENT` together with the self-hosted pair. The Convex CLI rejects that combination.
