#!/bin/sh
# Fetch everything into data/: the Scripting News OPML archive and DaveNet (git), the live blog outline, and this.how (crawled).
set -eu
dir=data/Scripting-News
if [ -d "$dir/.git" ]; then
  # A shallow clone can't fast-forward, so take the new tip outright.
  git -C "$dir" fetch --depth 1 origin master
  git -C "$dir" reset -q --hard FETCH_HEAD
else
  git clone --depth 1 --filter=blob:none --sparse https://github.com/scripting/Scripting-News.git "$dir"
fi
git -C "$dir" sparse-checkout set blog/opml blog/earlyScriptingNews/davenet blog/opmlOtherSources/DaveNet
node src/thishow.ts data/this.how
node src/live.ts data/live/blog.opml
