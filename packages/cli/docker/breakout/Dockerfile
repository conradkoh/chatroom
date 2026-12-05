# Chatroom breakout room runtime: this repo's CLI plus the Claude, OpenCode and Pi CLIs, non-root.
#
# No credential is baked in. Each turn the host daemon `docker exec`s exactly one credential
# (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY for claude-sdk; OPENCODE_API_KEY for opencode-sdk and
# pi-sdk) as an environment variable; see
# packages/cli/src/daemon/infrastructure/local/breakout/breakout-exec-env.ts.
#
# The build context must contain chatroom-cli.tgz and chatroom-cli.deps.json, produced by
# stage-context.sh from the packed npm tarball of this repo's CLI.
FROM node:24-bookworm-slim

# git/rg/ssh for agent tool calls, tini for signal reaping, procps for ps/pgrep diagnostics.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tini procps openssh-client ripgrep \
 && rm -rf /var/lib/apt/lists/*

# The OpenCode CLI is image-only: it is never a chatroom-cli dependency, so the host install never
# grows. Its postinstall materialises the ~210 MB platform binary, so it must be allowed to run.
ARG OPENCODE_CLI_VERSION=2.0.32
RUN npm install -g --fetch-retries=5 --fetch-retry-mintimeout=20000 "@opencode/cli@${OPENCODE_CLI_VERSION}"

# Install dependencies before the release tarball. A CLI release then changes only the small
# extraction layer; the dependency layers keep the same cache key.
# `npm install` fetches the SDK's ~113 MB platform-native package; a transient ECONNRESET
# otherwise fails the whole image build, so let npm retry instead of restarting the build.
# Do not pass --omit=optional.
COPY chatroom-cli.deps.json /usr/local/lib/node_modules/chatroom-cli/package.json
RUN cd /usr/local/lib/node_modules/chatroom-cli \
 && npm install --omit=dev --fetch-retries=5 --fetch-retry-mintimeout=20000

COPY chatroom-cli.tgz /tmp/chatroom-cli.tgz
RUN tar -xzf /tmp/chatroom-cli.tgz -C /usr/local/lib/node_modules/chatroom-cli --strip-components=1 \
 && rm /tmp/chatroom-cli.tgz \
 && chatroom_bin="$(node -e "console.log(require('/usr/local/lib/node_modules/chatroom-cli/package.json').bin.chatroom)")" \
 && ln -sf "/usr/local/lib/node_modules/chatroom-cli/$chatroom_bin" /usr/local/bin/chatroom \
 && chmod +x "/usr/local/lib/node_modules/chatroom-cli/$chatroom_bin"

# Link Pi explicitly because npm does not link its bin here. Pi's `exports` map does not expose
# its bin file, so the link targets the file by its install path.
RUN ln -s "$(node -e "const p=require('path');const a=process.arch==='arm64'?'arm64':'x64';console.log(p.join(p.dirname(require.resolve('@anthropic-ai/claude-agent-sdk-linux-'+a+'/package.json',{paths:['/usr/local/lib/node_modules/chatroom-cli']})),'claude'))")" /usr/local/bin/claude \
 && ln -sf "$(npm root -g)/chatroom-cli/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" /usr/local/bin/pi

COPY chatroom-exec chatroom-exec-kill /usr/local/bin/
RUN chmod 0755 /usr/local/bin/chatroom-exec /usr/local/bin/chatroom-exec-kill \
 && mkdir -p /workspace && chown node:node /workspace

# Fail the build, not the room, when a harness CLI is missing.
RUN command -v claude && command -v chatroom && command -v opencode && command -v pi

LABEL org.opencontainers.image.source="https://github.com/conradkoh/chatroom" \
      org.opencontainers.image.description="Chatroom breakout room runtime"

# Claude Code refuses --dangerously-skip-permissions as root, so the room runs as `node`.
USER node
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["sleep","infinity"]
