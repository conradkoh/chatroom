# Convex Codegen in a Container

`pnpm codegen` and the pre-commit hook run Convex codegen in a Docker container by default. The recipe bundles a self-hosted Convex backend and writes the generated bindings back to the repository.

## How codegen chooses a path

The codegen command runs one of three paths:

1. **Container**: `docker info` succeeds. The command builds the image with `docker compose -p convex-codegen-build build codegen`, runs `docker compose -p convex-codegen-<id> run --rm codegen` from the repository root, then tears down that per-run Compose project.
2. **Host**: Docker is unreachable and a deployment selection exists. The command runs the turbo backend codegen task on the host.
3. **Skip**: Docker is unreachable and no deployment selection exists. The command prints one warning line and exits 0 so the commit continues.

The pre-commit hook calls `bun scripts/convex-codegen.ts --staged`. This entry compares the staged files with the codegen inputs:

- `services/backend/convex`, excluding `services/backend/convex/_generated`
- `services/backend/package.json`
- `pnpm-lock.yaml`

When no staged file matches, the hook exits 0 without a Docker probe and without output. Set `CONVEX_CODEGEN_SKIP=1` to skip a run when codegen inputs are staged. It prints one warning line and exits 0.

The container teardown runs after a successful run, a failed run, and a timed-out run. It keeps the codegen exit status. A teardown failure prints one warning line and does not change the exit status.

Inside the container Docker is unavailable and the entrypoint exports the self-hosted selection. The container therefore takes the host path and does not start a second container.

## Why codegen needs a deployment selection

The host path runs the turbo `codegen` task. Turborepo runs the `codegen` task in strict env mode. Strict mode removes process environment variables that `turbo.json` does not declare in `passThroughEnv`. The `codegen` task passes the Convex selection names through to the Convex CLI. It also passes `CONVEX_CODEGEN_IN_CONTAINER` so that the host path inside the container applies no second timeout.

The Convex CLI selects a deployment from one of these inputs:

- `CONVEX_DEPLOY_KEY` for a managed Convex Cloud deployment.
- `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` together for a self-hosted deployment.
- `CONVEX_DEPLOYMENT` for a configured local or Cloud project.

`CONVEX_URL` alone does not select a deployment. The Convex CLI reports `No CONVEX_DEPLOYMENT set`.

## Isolation and image reuse

Each container run owns one per-run Compose project named `convex-codegen-<8 hex chars>`. The project owns the backend container, the one-off codegen container, its network, and its `convex-data` volume. Two concurrent runs never share a container or a volume. Teardown removes the per-run project resources after each run.

The image build uses one separate fixed Compose project named `convex-codegen-build`. That project labels only the built image. It creates no containers, networks, or volumes, and teardown never targets it.

The codegen image has the tag `next-convex-codegen:<12 hex chars>`. The tag comes from the absolute checkout path, so each checkout keeps its own cache and never retags the image of another checkout. Teardown keeps the image.

`docker/codegen.Dockerfile` copies the workspace manifests first and runs `pnpm install` in a separate layer. It copies the runtime source after the install layer. The container path builds the image before each run. A warm run reuses the cached install layer and copies only the source layer. A change outside the copied files keeps every image layer identical.

Docker Compose records the Compose project name in the image configuration of each build. The fixed build project keeps that name constant, so a rebuild with unchanged copied inputs keeps the same image ID. A rebuild produces no new dangling image. The image layers and the `next-convex-codegen:<checkout-key>` tag stay the same.

A first run on a new checkout builds the install layer from scratch. This cold build can take longer than the hook budget. Run `pnpm codegen` once after you clone or after the lockfile changes.

## Timeouts

| Step                     | Hook budget | Explicit and CI budget |
| ------------------------ | ----------- | ---------------------- |
| `docker info` probe      | 10s         | 10s                    |
| Container run            | 80s         | 300s                   |
| Teardown, all steps      | 15s         | 15s                    |
| Host turbo path          | 60s         | 180s                   |
| Kill grace after SIGTERM | 3s          | 3s                     |

The hook uses the hook budget. `pnpm codegen` and `--host` use the explicit budget. CI uses the explicit budget.

On timeout the runner sends `SIGTERM` to the child process group. It sends `SIGKILL` to the group after the kill grace. In the hook path a timeout prints one warning line and exits 0 so the commit continues. In an explicit run and in `--host` a timeout prints one warning line and exits 124.

Inside the container `CONVEX_CODEGEN_IN_CONTAINER=1` removes the host timeout.

## Run codegen in the container

Prerequisite: Docker with the Compose plugin.

From the repository root, run:

```bash
docker compose run --rm --build codegen
```

The manual command uses the default Compose project name and the default image tag `next-convex-codegen:local`. The recipe performs these steps:

1. Builds the codegen image from `docker/codegen.Dockerfile` with the root and backend dependencies.
2. Starts `ghcr.io/convex/convex-backend` and waits for `GET /version`.
3. Generates an admin key from the `convex-data` volume and runs `pnpm codegen`.

The codegen container writes `services/backend/convex/_generated/` to the host working tree. It does not publish backend ports to the host.

The image copies the repository at build time. Use `--build` after you change `convex/` inputs or package manifests. The automatic path builds the image in `convex-codegen-build` before each run.

## Clean up

The automatic container path tears down its per-run project after every run. It does not remove the codegen image.

Leftovers can remain after a manual run or after an external `SIGKILL` of a run. List the project labels:

```bash
docker ps -a --format '{{.Label "com.docker.compose.project"}}' | sort -u | grep '^convex-codegen-'
```

The label filter matches one exact project name. Replace `<project>` with a name from the list, then remove the containers:

```bash
docker rm --force $(docker ps -aq --filter label=com.docker.compose.project=<project>)
```

Remove the remaining project resources:

```bash
docker compose -p <project> down --volumes --remove-orphans
```

`--volumes` removes the project `convex-data` volume. The next run generates a new instance secret and admin key.

To remove the cached codegen image for one checkout, run `docker image rm next-convex-codegen:<checkout-key>`.

The container path leaves no new dangling image. Leftover images can remain from earlier runs or from a manual `docker compose run --rm --build` run. To remove all dangling images on the machine, run `docker image prune`.

## CI staleness check

The `tests` job in `.github/workflows/ci.yml` runs `bun scripts/convex-codegen.ts --strict`. It then compares `services/backend/convex/_generated` with the committed files. When the check finds a difference, the job fails and prints the diff.

`--strict` uses the explicit budget, exits 124 on timeout, and exits 1 when codegen cannot run. A skip result (Docker is unreachable and no deployment selection exists) prints the skip warning line and fails the step. Dispatch without `--strict` still exits 0 on skip.

A skipped hook run can commit stale bindings. To repair them locally, run `pnpm codegen` and commit the result.

## Fall back to the host environment

Set a deployment selection in the process environment. The host path runs only when Docker is unreachable. For a self-hosted backend:

```bash
export CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210
export CONVEX_SELF_HOSTED_ADMIN_KEY="<admin key>"
pnpm codegen
```

Do not set `CONVEX_DEPLOYMENT` together with the self-hosted pair. The Convex CLI rejects that combination.
