# Fleet image for the ephemeral machine fleet.
#
# The host builds the CLI tarball (`pnpm --filter chatroom-cli publish:prepare`)
# and copies it into the build context. The image installs that tarball, so the
# in-container `chatroom` binary matches the host branch.
#
# The image is platform-neutral. CI builds linux/amd64 and linux/arm64 with
# buildx. Do not pin --platform in this file.

FROM node:24-bookworm-slim

RUN mkdir -p /run/chatroom/fleet

COPY chatroom-cli-*.tgz /tmp/chatroom-cli.tgz
RUN npm install -g /tmp/chatroom-cli.tgz && rm -f /tmp/chatroom-cli.tgz

LABEL dev.chatroom.fleet.image="true"

# node-launch wraps the CLI in spawnSync, which cannot forward SIGTERM, so
# `docker stop` would skip markDaemonOffline. Node is PID 1 here and receives
# the signal directly. The image carries no backend address and no credential.
ENTRYPOINT ["node", "--experimental-sqlite", "/usr/local/lib/node_modules/chatroom-cli/dist/index.js"]
CMD ["machine", "daemon", "start"]
