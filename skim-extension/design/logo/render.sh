#!/bin/zsh
# Re-render icon PNGs from the SVGs here. Usage: ./render.sh   (needs Google Chrome + ImageMagick)
set -e
cd "${0:A:h}"
CH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for n in stone s-highlighter skim-wordmark s-small; do
  printf '<html><body style="margin:0;background:transparent"><img src="%s.svg" width="512" height="512" style="display:block"></body></html>' $n > _r.html
  "$CH" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 --window-size=512,512 --screenshot="$PWD/$n-512.png" "file://$PWD/_r.html" 2>/dev/null
done
rm -f _r.html
I=../../src/static/icon-sets
mkdir -p $I/stone $I/wordmark
for s in 16 32 48 128; do
  magick stone-512.png -filter Lanczos -resize ${s}x${s} $I/stone/$s.png
  if [ $s -le 32 ]; then src=s-small; else src=skim-wordmark; fi
  magick $src-512.png -filter Lanczos -resize ${s}x${s} -unsharp 0x0.6 $I/wordmark/$s.png
done
echo "icons rendered into src/static/icon-sets/{stone,wordmark}"
