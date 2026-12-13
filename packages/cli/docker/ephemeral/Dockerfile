# Fleet image for the ephemeral machine fleet.
#
# The host builds the CLI tarball (`pnpm --filter chatroom-cli publish:prepare`)
# and copies it into the build context. The image installs that tarball, so the
# in-container `chatroom` binary matches the host branch.
#
# The image is platform-neutral. CI builds linux/amd64 and linux/arm64 with
# buildx. Do not pin --platform in this file.
#
# `git` and `gh` ship for parity with the host plane: the child workspace holds
# a real repository and authenticates HTTPS through the host `gh` login. Pin the
# release and both checksums, so a wrong asset fails the publish, not a user.

FROM node:24-bookworm-slim

ARG GH_VERSION=2.107.0
ARG GH_SHA256_AMD64=3ff57ee1d323cf8ccb836f8fa4e59b9490aec0ebf596478e90f2ddd796bbb270
ARG GH_SHA256_ARM64=2aa49071b5cc4665ae6f3af7d513f874fa9a648daf0aa4107f0630444ffbca1f

RUN mkdir -p /run/chatroom/fleet

# `--no-install-recommends` keeps the image small; the apt lists are removed in
# the same layer so they never reach the published manifest.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Install `curl` only for the download and purge it in the same layer, so the
# published image carries no download-only tool. Key the download and the
# checksum to the Debian architecture, so one Dockerfile serves both platforms.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends curl; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) sha="$GH_SHA256_AMD64" ;; \
      arm64) sha="$GH_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.tar.gz" \
      -o /tmp/gh.tgz; \
    echo "${sha}  /tmp/gh.tgz" | sha256sum -c -; \
    tar -xzf /tmp/gh.tgz -C /tmp; \
    install -m 0755 "/tmp/gh_${GH_VERSION}_linux_${arch}/bin/gh" /usr/local/bin/gh; \
    rm -rf /tmp/gh.tgz "/tmp/gh_${GH_VERSION}_linux_${arch}"; \
    apt-get purge -y --auto-remove curl; \
    rm -rf /var/lib/apt/lists/*

COPY chatroom-cli-*.tgz /tmp/chatroom-cli.tgz
RUN npm install -g /tmp/chatroom-cli.tgz && rm -f /tmp/chatroom-cli.tgz

LABEL dev.chatroom.fleet.image="true"

# node-launch wraps the CLI in spawnSync, which cannot forward SIGTERM, so
# `docker stop` would skip markDaemonOffline. Node is PID 1 here and receives
# the signal directly. The image carries no backend address and no credential.
ENTRYPOINT ["node", "--experimental-sqlite", "/usr/local/lib/node_modules/chatroom-cli/dist/index.js"]
CMD ["machine", "daemon", "start"]
