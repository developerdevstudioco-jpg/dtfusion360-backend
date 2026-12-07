#!/bin/sh
set -eu

echo "Updating ClamAV virus definitions..."
if ! freshclam; then
  echo "Warning: the immediate ClamAV definition update failed; continuing with the existing database." >&2
fi

# Keep definitions current while the Node server is running. If the updater
# cannot start, uploads remain fail-closed because virus scanning is required.
if ! freshclam --daemon; then
  echo "Warning: the ClamAV background definition updater could not start." >&2
fi

exec "$@"
