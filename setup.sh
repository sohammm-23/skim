#!/usr/bin/env bash
# ai-video-summarizer setup — one shot install
set -e
cd "$(dirname "$0")"

dim() { printf "\033[2m%s\033[0m\n" "$1"; }
hr()  { printf "\033[32m%s\033[0m\n" "$1"; }
warn(){ printf "\033[33m%s\033[0m\n" "$1"; }

say() { printf "  %s\n" "$1"; }

# ---------------------------------------------------------- binaries
missing_bin=()
command -v ffmpeg >/dev/null || missing_bin+=(ffmpeg)
command -v tesseract >/dev/null || missing_bin+=(tesseract)

if [ ${#missing_bin[@]} -gt 0 ]; then
  warn "missing: ${missing_bin[*]}"
  if command -v brew >/dev/null; then
    say "installing via brew…"
    brew install "${missing_bin[@]}"
  elif command -v apt-get >/dev/null; then
    say "installing via apt…"
    pkgs=""
    for b in "${missing_bin[@]}"; do
      case "$b" in
        ffmpeg|tesseract) pkgs="$pkgs $b" ;;
        *) pkgs="$pkgs $b" ;;
      esac
    done
    sudo apt-get update -qq && sudo apt-get install -y -qq $pkgs
  else
    warn "install ffmpeg + tesseract manually, then rerun."
    exit 1
  fi
else
  hr "✓ ffmpeg + tesseract present"
fi

# ---------------------------------------------------------- python env
if command -v uv >/dev/null; then
  say "venv via uv…"
  uv venv .venv >/dev/null 2>&1 || true
  uv pip install --python .venv/bin/python -r requirments.txt >/dev/null
else
  say "venv via python3…"
  python3 -m venv .venv
  .venv/bin/pip install -q --upgrade pip
  .venv/bin/pip install -q -r requirments.txt
fi
hr "✓ dependencies installed"

# ---------------------------------------------------------- .env
if [ ! -f .env ]; then
  cat > .env <<'ENV'
GROK_API_KEY=
NOTION_TOKEN=
NOTION_PARENT_ID=
OBSIDIAN_VAULT_PATH=
ENV
  say ".env created. paste your free Groq key (https://console.groq.com/keys):"
  read -r KEY || true
  if [ -n "$KEY" ]; then
    sed -i.bak "s|^GROK_API_KEY=.*|GROK_API_KEY=$KEY|" .env && rm -f .env.bak
    hr "✓ key saved to .env"
  else
    hr "✓ .env created (no key given — add GROK_API_KEY=<key> to .env before generating)"
  fi
else
  hr "✓ .env already there"
fi

# ---------------------------------------------------------- done
blank() { echo; }
blank
hr "setup complete"
blank
dim "  run a first test:" 
echo    "  .venv/bin/python skim.py \"https://www.youtube.com/watch?v=jNQXAC9IVRw\""
blank
dim "  or the full thing:"
echo    "  .venv/bin/python skim.py \"<youtube link>\" --export html,pdf,obsidian"
blank
dim "  interactive:"
echo    "  .venv/bin/python skim.py"
blank
