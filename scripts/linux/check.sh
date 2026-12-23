#!/usr/bin/env bash
# Installs the Linux package in a clean container of one distribution and proves the app works
# there (docs/CI-CD.md CI-31). Run as root, in the container:
#
#   scripts/linux/check.sh <akou .deb or .rpm> <results folder>
#
# with the models (scripts/linux/models.ts) in AKOU_MODELS_DIR. In order:
#
# 1. The package installs with nothing but what it depends on, and every program and library in it
#    finds all it links. The test tools come after, so none of them hides a missing dependency.
# 2. The control: with one library the app links hidden, the same start check must fail, and the
#    app must name that library. A check that passes there would prove nothing.
# 3. scripts/linux/check.ts as a normal user, over a virtual sound server: on an X11 display, then
#    on a headless Wayland compositor.
# 4. The package removes itself cleanly.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
prefix=/usr/lib/akou
export XDG_RUNTIME_DIR=/tmp/akou-rig

# As the user: one desktop session (x11 or wayland), then the check in it, run by the app's own Bun.
if [ "${1:-}" = --session ]; then
  kind=$2 mode=$3 out=$4
  if [ ! -f "$HOME/rig.txt" ]; then
    "$here/../capture-rig.sh" pipewire >"$HOME/rig.txt"
  fi
  DBUS_SESSION_BUS_ADDRESS=$(sed -n 's/^DBUS_SESSION_BUS_ADDRESS=//p' "$HOME/rig.txt")
  export DBUS_SESSION_BUS_ADDRESS
  if [ "$kind" = x11 ]; then
    Xvfb :90 -screen 0 1280x800x24 -nolisten tcp >"$HOME/xvfb.log" 2>&1 &
    session=$!
    export DISPLAY=:90 XDG_SESSION_TYPE=x11
    for _ in $(seq 1 50); do xprop -root >/dev/null 2>&1 && break; sleep 0.1; done
    openbox --sm-disable >"$HOME/openbox.log" 2>&1 &
  else
    weston --backend=headless --xwayland --socket=akou-wayland --width=1280 --height=800 \
      --idle-time=0 --log="$HOME/weston.log" >/dev/null 2>&1 &
    session=$!
    for _ in $(seq 1 300); do grep -q 'listening on display' "$HOME/weston.log" 2>/dev/null && break; sleep 0.1; done
    DISPLAY=$(sed -n 's/.*listening on display \(:[0-9]*\).*/\1/p' "$HOME/weston.log")
    export DISPLAY XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=akou-wayland
  fi
  code=0
  "$prefix/bin/bun" "$here/check.ts" "$mode" "$out" || code=$?
  kill "$session" 2>/dev/null || true
  exit "$code"
fi

package=$(realpath "$1") out=$(realpath "$2")
# shellcheck source=/dev/null
. /etc/os-release
echo "== $PRETTY_NAME, $(uname -m), $(getconf GNU_LIBC_VERSION)"

as_user() {
  runuser -u tester -- env -i HOME=/home/tester USER=tester LANG=C.UTF-8 \
    PATH=/usr/bin:/bin:/usr/sbin:/sbin AKOU_MODELS_DIR="${AKOU_MODELS_DIR:?}" \
    "$here/check.sh" --session "$@"
}

echo "== 1. install, with only what the package asks for"
if command -v apt-get >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends "$package" >/tmp/install.log 2>&1 || { tail -40 /tmp/install.log; exit 1; }
else
  dnf install -y -q --setopt=install_weak_deps=False "$package" >/tmp/install.log 2>&1 || { tail -40 /tmp/install.log; exit 1; }
fi
# The launcher puts its own folder on the library path, so the libraries beside it are found there.
missing=0 linked=0
while IFS= read -r -d '' f; do
  [ "$(head -c4 "$f" | od -An -c | tr -d ' ')" = '177ELF' ] || continue
  linked=$((linked + 1))
  if LD_LIBRARY_PATH="$prefix/bin" ldd "$f" 2>/dev/null | grep 'not found' | sed "s|^|$f: |"; then missing=1; fi
done < <(find "$prefix" -type f -print0)
[ "$linked" -ge 8 ] || { echo "only $linked programs and libraries were looked at"; exit 1; }
[ "$missing" = 0 ] || { echo "the package leaves libraries out"; exit 1; }
echo "ok: $linked programs and libraries find everything they link"
[ "$(readlink -f /usr/bin/akou)" = "$prefix/Resources/app/bun/akou" ]
[ -z "$(find "$prefix" -not -user root -o -perm /022 -not -type l)" ] || { echo "files others can write"; exit 1; }

echo "== test tools"
if command -v apt-get >/dev/null; then
  apt-get install -y -qq --no-install-recommends xvfb openbox xdotool x11-utils imagemagick dbus \
    pipewire pipewire-bin pipewire-pulse wireplumber pulseaudio-utils weston xwayland procps \
    desktop-file-utils fonts-dejavu-core >/tmp/tools.log 2>&1 || { tail -40 /tmp/tools.log; exit 1; }
else
  dnf install -y -q --setopt=install_weak_deps=False xorg-x11-server-Xvfb openbox xdotool xprop \
    ImageMagick dbus-daemon pipewire pipewire-utils pipewire-pulseaudio wireplumber \
    pulseaudio-utils weston xorg-x11-server-Xwayland procps-ng util-linux desktop-file-utils \
    dejavu-sans-fonts >/tmp/tools.log 2>&1 || { tail -40 /tmp/tools.log; exit 1; }
fi
desktop-file-validate /usr/share/applications/akou.desktop
useradd -m tester
mkdir -p /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
install -d -o tester "$out"

echo "== 2. control: a library the app links is hidden"
lib=$(ldconfig -p | awk '/libayatana-appindicator3\.so\.1 /{print $NF; exit}')
mv "$lib" "$lib.hidden"
if as_user x11 starts "$out" >/tmp/control.log 2>&1; then
  cat /tmp/control.log
  echo "the start check passed without $lib: it cannot fail"
  exit 1
fi
grep -q 'libayatana-appindicator3' /tmp/control.log || { cat /tmp/control.log; echo "the app did not name the library it lacks"; exit 1; }
grep 'libayatana-appindicator3' /tmp/control.log | head -3
mv "$lib.hidden" "$lib"
echo "ok: the start check fails without $lib"

echo "== 3. X11"
as_user x11 full "$out"
echo "== 3. Wayland (headless Weston, the window through XWayland)"
as_user wayland wayland "$out" || { tail -30 /home/tester/weston.log; exit 1; }

echo "== 4. remove"
if command -v apt-get >/dev/null; then apt-get remove -y -qq akou >/dev/null; else dnf remove -y -q akou >/dev/null; fi
for left in "$prefix" /usr/bin/akou /usr/share/applications/akou.desktop; do
  if [ -e "$left" ] || [ -L "$left" ]; then echo "$left is still there"; exit 1; fi
done
echo "ok: nothing is left behind"
