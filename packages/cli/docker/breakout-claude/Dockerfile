# Chatroom breakout room runtime: this repo's CLI plus the Claude Code native binary, non-root.
#
# No credential is baked in. Each turn the host daemon `docker exec`s exactly one credential
# (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY) as an environment variable; see
# packages/cli/src/daemon/infrastructure/local/breakout/breakout-exec-env.ts.
#
# The build context must contain chatroom-cli.tgz, the packed npm tarball of this repo's CLI
# (`pnpm --filter chatroom-cli breakout-image:build` copies it here; CI copies it too).
FROM node:24-bookworm-slim

# git/rg/ssh for agent tool calls, tini for signal reaping, procps for ps/pgrep diagnostics.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates tini procps openssh-client ripgrep \
 && rm -rf /var/lib/apt/lists/*

# `npm install -g` fetches the SDK's ~113 MB platform-native package; a transient ECONNRESET
# otherwise fails the whole image build, so let npm retry instead of restarting the build.
# Do not pass --omit=optional.
COPY chatroom-cli.tgz /tmp/chatroom-cli.tgz
RUN npm install -g --fetch-retries=5 --fetch-retry-mintimeout=20000 /tmp/chatroom-cli.tgz && rm /tmp/chatroom-cli.tgz \
 && ln -s "$(node -e "const p=require('path');const a=process.arch==='arm64'?'arm64':'x64';console.log(p.join(p.dirname(require.resolve('@anthropic-ai/claude-agent-sdk-linux-'+a+'/package.json',{paths:['/usr/local/lib/node_modules/chatroom-cli']})),'claude'))")" /usr/local/bin/claude

COPY chatroom-claude-exec chatroom-exec-kill /usr/local/bin/
RUN chmod 0755 /usr/local/bin/chatroom-claude-exec /usr/local/bin/chatroom-exec-kill \
 && mkdir -p /workspace && chown node:node /workspace

LABEL org.opencontainers.image.source="https://github.com/conradkoh/chatroom" \
      org.opencontainers.image.description="Chatroom breakout room Claude runtime"

# Claude Code refuses --dangerously-skip-permissions as root, so the room runs as `node`.
USER node
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["sleep","infinity"]
