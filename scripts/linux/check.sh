#!/usr/bin/env bash
# Installs the Linux package in a clean container of one distribution and proves the app works
# there (docs/CI-CD.md CI-31). Run as root, in the container:
#
#   scripts/linux/check.sh <akou .deb or .rpm> <results folder>
#
# On Arch Linux it takes the x64 .deb, first builds the AUR package from it (scripts/bump-aur.ts,
# CI-32), and installs that.
#
# with the models (scripts/linux/models.ts) in AKOU_MODELS_DIR. In order:
#
# 1. The package installs with nothing but what it depends on, and every program and library in it
#    finds all it links. The test tools come after, so none of them hides a missing dependency.
#    On Arch, namcap must then agree that the package names every dependency.
# 2. The control: with one library the app links hidden, the same start check must fail, and the
#    app must name that library. A check that passes there would prove nothing.
# 3. scripts/linux/check.ts as a normal user, over a virtual sound server: on an X11 display, then
#    on a headless Wayland compositor, with the window on Wayland and then through XWayland.
# 4. The package removes itself cleanly.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
prefix=/usr/lib/akou
export XDG_RUNTIME_DIR=/tmp/akou-rig

# As the user: one desktop session (x11, wayland or xwayland), then the check in it, run by the app's own Bun.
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
    # Weston adds to its log, so each session starts an empty one: an older line would name a display that is gone.
    : >"$HOME/weston.log"
    weston --backend=headless --xwayland --socket=akou-wayland --width=1280 --height=800 \
      --idle-time=0 --log="$HOME/weston.log" >/dev/null 2>&1 &
    session=$!
    for _ in $(seq 1 300); do grep -q 'listening on display' "$HOME/weston.log" 2>/dev/null && break; sleep 0.1; done
    DISPLAY=$(sed -n 's/.*listening on display \(:[0-9]*\).*/\1/p' "$HOME/weston.log")
    export DISPLAY XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=akou-wayland
    # On GNOME and KDE the window stays on XWayland (DK-W1).
    if [ "$kind" = xwayland ]; then export XDG_CURRENT_DESKTOP=GNOME; fi
  fi
  code=0
  "$prefix/bin/bun" "$here/check.ts" "$mode" "$out" || code=$?
  kill "$session" 2>/dev/null || true
  # Gone before the next session, which uses the same socket and log.
  wait "$session" 2>/dev/null || true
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

# Arch: the AUR package, built from this .deb by a normal user, as makepkg demands. Leaves its path
# in $built, its files in $aur, and what the .deb holds in /tmp/deb.
build_aur() {
  local version
  # A mirror that is behind or busy gets another try. Arch has no partial upgrades: bring all of it
  # up to date first, the keyring before the rest, or an older image refuses newer signatures.
  for try in 1 2 3; do
    if pacman -Sy --noconfirm --needed archlinux-keyring && pacman -Su --noconfirm &&
      pacman -S --noconfirm --needed fakeroot diffutils; then break; fi
    [ "$try" -lt 3 ] || return 1
    sleep $((try * 15))
  done >/tmp/pacman.log 2>&1 || { tail -40 /tmp/pacman.log; return 1; }
  # A prerelease has no AUR package (bump-aur.ts refuses it), so its build is tried under the
  # version it leads to.
  version=$(basename "$package" -linux-x64.deb)
  version=${version#akou-}
  version=${version%%-*}
  useradd -m builder
  aur=/home/builder/akou-bin
  mkdir -p "$aur" /tmp/deb
  # Under the name the PKGBUILD gives its source, so makepkg finds it here and downloads nothing.
  cp "$package" "$aur/akou-$version-linux-x64.deb"
  (cd "$aur" && sha256sum -- *.deb) >/tmp/SHA256SUMS
  bsdtar -xOf "$package" data.tar.zst | bsdtar -xf - -C /tmp/deb
  "/tmp/deb$prefix/bin/bun" "$here/../bump-aur.ts" --sums /tmp/SHA256SUMS --version "$version" --out "$aur"
  cp "$aur/PKGBUILD" "$aur/.SRCINFO" "$out/"
  chown -R builder: "$aur"
  as_builder 'makepkg --printsrcinfo' >/tmp/srcinfo
  diff "$aur/.SRCINFO" /tmp/srcinfo || { echo "makepkg writes another .SRCINFO than bump-aur.ts"; return 1; }
  echo "ok: .SRCINFO is what makepkg --printsrcinfo says"
  # --nodeps: nothing is compiled, and what the package needs must come with its install below.
  as_builder 'makepkg --nodeps' >/tmp/makepkg.log 2>&1 || { tail -40 /tmp/makepkg.log; return 1; }
  grep -q "Found akou-$version-linux-x64.deb" /tmp/makepkg.log || { cat /tmp/makepkg.log; echo "makepkg did not use this run's .deb"; return 1; }
  built=$(find "$aur" -name '*.pkg.tar.*')
  # An empty list is one empty line to wc.
  { [ -n "$built" ] && [ "$(wc -l <<<"$built")" = 1 ]; } || { echo "expected one package: $built"; return 1; }
  echo "ok: makepkg built $(basename "$built"), $(stat -c %s "$built") bytes"
}
as_builder() {
  runuser -u builder -- env -i HOME=/home/builder USER=builder LANG=C.UTF-8 PATH=/usr/bin \
    bash -c "cd '$aur' && $1"
}

echo "== 1. install, with only what the package asks for"
name=akou
if command -v pacman >/dev/null; then
  name=akou-bin
  trap '[ $? = 0 ] || echo "::error title=Arch Linux::akou-bin failed on Arch Linux today. No release waits for this check, but the AUR keeps the last version until it passes: fix it, or rerun the failed jobs if a mirror was at fault"' EXIT
  build_aur
  pacman -U --noconfirm "$built" >/tmp/install.log 2>&1 || { tail -40 /tmp/install.log; exit 1; }
  diff -r --no-dereference "/tmp/deb$prefix" "$prefix" || { echo "makepkg changed the app's files"; exit 1; }
  echo "ok: the installed app is the .deb's, byte for byte"
elif command -v apt-get >/dev/null; then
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
if command -v pacman >/dev/null; then
  pacman -S --noconfirm --needed xorg-server-xvfb openbox xdotool xorg-xprop imagemagick dbus \
    pipewire pipewire-pulse wireplumber libpulse weston xorg-xwayland procps-ng desktop-file-utils \
    ttf-dejavu namcap >/tmp/tools.log 2>&1 || { tail -40 /tmp/tools.log; exit 1; }
elif command -v apt-get >/dev/null; then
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

if [ "$name" = akou-bin ]; then
  echo "== namcap, on the PKGBUILD and on the package"
  namcap "$aur/PKGBUILD" "$built" | tee "$out/namcap.txt"
  # Errors, and dependencies only another package brings. The rest of its warnings are about how
  # Bun, ElectroBun and sherpa-onnx were compiled. So is the one error let through: a folder of
  # sherpa-onnx's own build machine is still on the library path of its published module.
  namcap_problems() {
    grep -E ' E: |implicitly satisfied' "$1" |
      grep -vF "Insecure RPATH '/shared/build/install/lib' in file ('usr/lib/akou/Resources/app/bun/node_modules/sherpa-onnx-linux-x64/sherpa-onnx.node')"
  }
  if namcap_problems "$out/namcap.txt"; then echo "namcap found the problems above"; exit 1; fi
  # The control: the same package without one dependency.
  sed "/'webkit2gtk-4.1'/d" "$aur/PKGBUILD" >"$aur/PKGBUILD.control"
  mkdir -m 777 /tmp/control
  as_builder 'PKGDEST=/tmp/control PKGEXT=.pkg.tar makepkg --repackage --nodeps -p PKGBUILD.control' >/tmp/makepkg.log 2>&1 || { tail -40 /tmp/makepkg.log; exit 1; }
  namcap /tmp/control/*.pkg.tar >/tmp/control/namcap.txt
  namcap_problems /tmp/control/namcap.txt | grep webkit2gtk-4.1 || { echo "namcap did not miss webkit2gtk-4.1: it cannot fail"; exit 1; }
  rm -r /tmp/control
  echo "ok: namcap finds every dependency named, and misses one that is taken out"
fi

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
for kind in wayland xwayland; do
  echo "== 3. Wayland (headless Weston, the window on $kind)"
  as_user "$kind" "$kind" "$out" || { tail -30 /home/tester/weston.log; exit 1; }
done

echo "== 4. remove"
if command -v pacman >/dev/null; then
  pacman -R --noconfirm akou-bin >/dev/null
elif command -v apt-get >/dev/null; then
  apt-get remove -y -qq akou >/dev/null
else
  dnf remove -y -q akou >/dev/null
fi
for left in "$prefix" /usr/bin/akou /usr/share/applications/akou.desktop "/usr/share/licenses/$name"; do
  if [ -e "$left" ] || [ -L "$left" ]; then echo "$left is still there"; exit 1; fi
done
echo "ok: nothing is left behind"
