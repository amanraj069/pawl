# Pawl: the night crew, Tirion, and what the target app's checks need, in one image.
FROM node:22-bookworm-slim

# git for worktrees, Chromium for the target app's Playwright tests, tini to pass stop signals on.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git chromium tini tzdata \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app /work/target \
  && chown -R node:node /app /work

USER node
ENV HOME=/home/node \
    PATH=/home/node/.local/bin:$PATH \
    CLAUDE_CONFIG_DIR=/home/node/.claude
RUN mkdir -p /home/node/.tirion /home/node/.claude /home/node/.sonar

# Tirion CLI. TIRION_VERSION pins a release, empty takes the latest.
ARG TIRION_VERSION=""
RUN curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh \
    | sh -s -- --no-app ${TIRION_VERSION:+--version "$TIRION_VERSION"} \
  && tirion --version

# Claude Code, only for teams that run Tirion on a Claude plan. Other Tirion providers do not need it.
ARG WITH_CLAUDE_CODE=false
RUN if [ "$WITH_CLAUDE_CODE" = "true" ]; then \
      npm install --global --prefix /home/node/.local --no-audit --no-fund @anthropic-ai/claude-code; \
    fi

WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node . .
# The SonarScanner runs through npx at the version src/sonar/client.ts pins. Cache it now, not on the first night.
RUN npm cache add "$(sed -n 's/.*SCANNER_PACKAGE = "\(.*\)";/\1/p' src/sonar/client.ts)"

ENV TARGET_APP_PATH=/work/target \
    PW_CHROME=/usr/bin/chromium \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    TZ=Asia/Kolkata

ENTRYPOINT ["/usr/bin/tini", "--", "/app/scripts/docker-entrypoint.sh"]
# Waits for the night window, runs the crew, and exits after the morning report. compose restarts it for the next night.
CMD ["npm", "run", "night", "--", "--scheduled"]
