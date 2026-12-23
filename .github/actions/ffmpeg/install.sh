#!/usr/bin/env bash
# Installs FFmpeg on an Ubuntu runner from the packages in $DEBS, downloading only those that are missing.
#   install.sh key      reads the package lists and prints a cache key for the exact packages needed
#   install.sh install  downloads what is missing, installs, and leaves the packages in $DEBS
# Ubuntu's Azure mirror can slow to 60 KB/s, so each download gets two minutes;
# after the first failure the main archive is used instead.
set -euo pipefail

archives=/var/cache/apt/archives

leave_azure() {
  echo "Slow or failed download; trying archive.ubuntu.com" >&2
  grep -rl 'azure\.archive\.ubuntu\.com' /etc/apt | xargs -r sudo sed -i 's/azure\.archive\.ubuntu/archive.ubuntu/g'
}

update() { sudo timeout 120 apt-get update >&2; }
download() {
  sudo timeout 120 apt-get install --download-only --yes --no-install-recommends ffmpeg
}

case "$1" in
  key)
    update || { leave_azure; update; } || update
    apt-get install --print-uris --yes --no-install-recommends ffmpeg |
      grep "^'" | awk '{ print $2, $4 }' | sort | sha256sum | cut -c1-32
    ;;
  install)
    mkdir -p "$DEBS"
    find "$DEBS" -name '*.deb' -exec sudo cp -t "$archives" {} +
    download || { leave_azure; update; download; } || download
    sudo apt-get install --yes --no-install-recommends ffmpeg
    # Superseded packages leave the cache.
    sudo apt-get autoclean
    rm -f "$DEBS"/*.deb
    find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$DEBS" {} +
    ;;
esac
