# syntax=docker/dockerfile:1

# The Convex backend image supplies the admin-key generator and credential scripts.
# The generator binary needs GLIBC 2.38 or newer, so the codegen base image must be newer than bookworm.
FROM ghcr.io/convex/convex-backend@sha256:d715e9ec088784407ca4ba2d3db592702cd328d02c76cdca3852c0018f2a76b4 AS convex-backend

FROM node:22-trixie-slim

# Skip the husky install hook because the build context has no .git directory.
ENV HUSKY=0
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable

WORKDIR /workspace

# Install dependencies in a layer that changes only when manifests or the lockfile change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/webapp/package.json apps/webapp/package.json
COPY services/backend/package.json services/backend/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile --filter next-convex-starter-app --filter @workspace/backend...

# Copy runtime source after install so source edits reuse the dependency layer.
COPY turbo.json ./
COPY scripts ./scripts
COPY services/backend ./services/backend
COPY packages/shared ./packages/shared

COPY --from=convex-backend /convex/generate_key /convex/generate_admin_key.sh /convex/read_credentials.sh /convex/
COPY docker/codegen-entrypoint.sh /usr/local/bin/codegen-entrypoint.sh
RUN chmod +x /convex/generate_key /convex/generate_admin_key.sh /convex/read_credentials.sh /usr/local/bin/codegen-entrypoint.sh

ENTRYPOINT ["codegen-entrypoint.sh"]
CMD ["pnpm", "codegen"]
