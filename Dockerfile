# Hilbase, hosted. No packages to install: Node's built-ins do everything.
# Litestream (a single binary) backs the database up continuously when a bucket is configured.
FROM node:24-slim
ARG LITESTREAM_VERSION=0.3.13
ADD https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-v${LITESTREAM_VERSION}-linux-amd64.tar.gz /tmp/litestream.tar.gz
RUN tar -C /usr/local/bin -xzf /tmp/litestream.tar.gz && rm /tmp/litestream.tar.gz
# Litestream (Go) needs the system's trusted certificates to reach the backup bucket over HTTPS; node:slim has none
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY scripts ./scripts
COPY src ./src
COPY data ./data
COPY design ./design
COPY site ./site
COPY server ./server
COPY litestream.yml /etc/litestream.yml
RUN node scripts/build.mjs
ENV PORT=8787 TRAILNOTE_DB=/data/trailnote.db TRAILNOTE_SECURE=1
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
# starts as root only to hand the mounted volume to the node user, then drops to it (scripts/start.sh)
CMD ["sh", "scripts/start.sh"]
