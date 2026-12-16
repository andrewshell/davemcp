#!/bin/sh
# Fetch both sources into data/: the Scripting News OPML archive (git) and this.how (crawled).
set -eu
dir=data/Scripting-News
if [ -d "$dir/.git" ]; then
  git -C "$dir" pull --depth 1 --ff-only
else
  git clone --depth 1 --filter=blob:none --sparse https://github.com/scripting/Scripting-News.git "$dir"
  git -C "$dir" sparse-checkout set blog/opml
fi
node src/thishow.ts data/this.how
