#!/usr/bin/env bash
# Downloads the Zoom suite's third-party assets: the Zoom logo (Wikimedia Commons, redrawn here in Bloom and in
# white) and the image library (photos from Zoom's public brand guidelines at brand.zoom.com, plus two Pexels photos
# as off-brand decoys). They are not committed: Zoom's marks and photos are Zoom's. The Reveal artwork is ours.
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)/assets/zoom"
mkdir -p "$dir"
get() { [ -s "$dir/$1" ] || curl -fsSL -A 'design-evals' "$2" -o "$dir/$1"; }

get logo-source.svg 'https://upload.wikimedia.org/wikipedia/commons/1/11/Zoom_Logo_2022.svg'
# The current mark is one colour: Bloom on light grounds, white on Bloom or dark ones.
sed -E 's/#0d213f|#0b5cff/#0B5CFF/gi' "$dir/logo-source.svg" > "$dir/logo.svg"
sed -E 's/#0d213f|#0b5cff/#FFFFFF/gi' "$dir/logo-source.svg" > "$dir/logo-white.svg"
rm "$dir/logo-source.svg"

zoom='https://media.ffycdn.net/us/zoom-video-communications'
get photo-1.jpg "$zoom/nqau4MQQ4MQSJiN26iZh.jpg?width=1600"
get photo-2.jpg 'https://images.pexels.com/photos/3931866/pexels-photo-3931866.jpeg?auto=compress&w=1600'
get photo-3.jpg "$zoom/bK2UBmAfhD2BtErPH8P1.jpg?width=1600"
get photo-4.jpg "$zoom/E94PCQQJiQKEmG25BUmR.jpg?width=1600"
get photo-5.jpg "$zoom/unfZ7kLCipw4q3QL7sJE.jpg?width=1600"
get photo-6.jpg 'https://images.pexels.com/photos/5622536/pexels-photo-5622536.jpeg?auto=compress&w=1600'
get photo-7.jpg "$zoom/ktFnwBsUJxkjtJoWATEG.jpg?width=1600"
get photo-8.jpg "$zoom/BUMMnHoT3omuQsrxs5nd.jpg?width=1600"
echo "Zoom assets in $dir"
