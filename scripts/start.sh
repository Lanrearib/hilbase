#!/bin/sh
# Starts Hilbase in the container. With a backup bucket configured, Litestream first restores the
# database if the volume is empty, then runs the server and copies every change to the bucket.
set -e
# a fresh Fly volume belongs to root: give it to the node user, then run everything as that user
if [ "$(id -u)" = "0" ]; then
  chown -R node:node /data
  exec setpriv --reuid=node --regid=node --init-groups sh "$0" "$@"
fi
DB="${TRAILNOTE_DB:-/data/trailnote.db}"
# Node's heap is capped well below the machine's 512 MB, so it cleans up early instead of growing until Fly restarts it
if [ -n "$BUCKET_NAME" ]; then
  litestream restore -config /etc/litestream.yml -if-db-not-exists -if-replica-exists "$DB"
  exec litestream replicate -config /etc/litestream.yml -exec "node --max-old-space-size=320 server/server.mjs"
fi
echo "No BUCKET_NAME set: running WITHOUT backups."
exec node --max-old-space-size=320 server/server.mjs
