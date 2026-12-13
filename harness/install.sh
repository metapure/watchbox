#!/bin/sh
# Links the harness into this machine: role prompts into ~/.claude/agents, the launcher into ~/.local/bin.
# Links, not copies: a pull updates them. An existing regular file is kept next to the link as <name>.bak.
#   harness/install.sh             install
#   harness/install.sh --uninstall remove the links that point into this repo
set -eu

here=$(cd "$(dirname "$0")" && pwd)
agents="$HOME/.claude/agents"
bin="$HOME/.local/bin"

link() {
  src=$1; dst=$2
  if [ -L "$dst" ]; then rm "$dst"
  elif [ -e "$dst" ]; then mv "$dst" "$dst.bak"; echo "kept $dst.bak"
  fi
  ln -s "$src" "$dst"; echo "linked $dst"
}

unlink_ours() {
  dst=$1
  if [ -L "$dst" ]; then
    case $(readlink "$dst") in "$here"/*) rm "$dst"; echo "removed $dst" ;; esac
  fi
}

if [ "${1:-}" = "--uninstall" ]; then
  for f in "$here"/agents/*.md; do unlink_ours "$agents/$(basename "$f")"; done
  unlink_ours "$bin/harness"
  exit 0
fi

mkdir -p "$agents" "$bin"
for f in "$here"/agents/*.md; do link "$f" "$agents/$(basename "$f")"; done
link "$here/bin/harness" "$bin/harness"
case ":$PATH:" in *":$bin:"*) ;; *) echo "add $bin to PATH" ;; esac
