#!/bin/sh
# Clone or update just the monthly OPML archive of Scripting News.
set -eu
dir=data/Scripting-News
if [ -d "$dir/.git" ]; then
  git -C "$dir" pull --depth 1 --ff-only
else
  git clone --depth 1 --filter=blob:none --sparse https://github.com/scripting/Scripting-News.git "$dir"
  git -C "$dir" sparse-checkout set blog/opml
fi
