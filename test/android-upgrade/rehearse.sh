#!/usr/bin/env bash
# CI only. Run against the fresh emulator created for this job.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${ANDROID_SERIAL:-}" == emulator-5554 ]]
[[ "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" == 1 ]]
[[ "$(adb emu avd name | head -1 | tr -d '\r')" == folio-upgrade ]]
stable=org.fanfolio
preview=org.fanfolio.v6preview
fixture="$PWD/test/android-upgrade/library.py"
cd "$RUNNER_TEMP"
adb root
adb wait-for-device
test "$(adb shell id -u | tr -d '\r')" = 0
adb shell input keyevent 82
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb logcat -c

seed_library() {
  local package=$1 title=$2 apk=$3 base="/data/user/0/$1"
  local library
  library="$(mktemp -d)/archive.db"
  python3 "$fixture" seed "$library" "$title" "$apk"
  local uid
  uid=$(adb shell stat -c %u "$base" | tr -d '\r')
  [[ $uid =~ ^[0-9]+$ && "$uid" -ge 10000 ]]
  adb shell "test ! -e $base/files/archive.db && mkdir -p $base/files"
  adb push "$library" "$base/files/archive.db"
  adb shell "chown $uid:$uid $base/files $base/files/archive.db && restorecon -RF $base/files"
}

check_library() {
  local package=$1 title=$2 version=$3
  adb shell am force-stop "$package"
  local snapshot
  snapshot=$(mktemp -d)
  # Pull the WAL alongside the database if the process stopped before checkpointing.
  local source="/data/user/0/$package/files/archive.db"
  adb pull "$source" "$snapshot/archive.db"
  if adb shell test -s "$source-wal"; then
    adb pull "$source-wal" "$snapshot/archive.db-wal"
  fi
  python3 "$fixture" "${4:-check}" "$snapshot/archive.db" "$title" "$version"
}

open_screen() {
  local package=$1 title=$2
  adb shell am start -W -n "$package/org.fanfolio.MainActivity"
  for attempt in {1..12}; do
    if timeout 12 adb shell ': > /data/local/tmp/folio.xml; uiautomator dump /data/local/tmp/folio.xml' &&
       adb shell cat /data/local/tmp/folio.xml >screen.xml && grep -Fq "$title" screen.xml; then
      echo "Screen displays $title"
      return
    fi
    sleep 1
  done
  cat screen.xml || true
  adb logcat -d -t 150
  return 1
}

# The v3 copy and the simulated stable update share only the job's temporary key.
adb install -g stable-test.apk
adb install -g alpha5.apk
seed_library "$stable" 'Stable Harbour' stable-test.apk
seed_library "$preview" 'Preview Orchard' alpha5.apk
open_screen "$stable" 'Stable Harbour'
check_library "$stable" 'Stable Harbour' v3
open_screen "$preview" 'Preview Orchard'
check_library "$preview" 'Preview Orchard' v6

# Use the original signed prereleases for the real Preview update.
adb install -r -g alpha6.apk
adb install -r -g alpha7.apk
adb install -r -g alpha8.apk
open_screen "$preview" 'Preview Orchard'
check_library "$preview" 'Preview Orchard' v6
check_library "$stable" 'Stable Harbour' v3
for release in alpha14.apk beta1.apk beta2.apk; do
  adb install -r -g "$release"
  open_screen "$preview" 'Preview Orchard'
  check_library "$preview" 'Preview Orchard' v6
  check_library "$stable" 'Stable Harbour' v3
done
adb shell wm user-rotation lock 1
open_screen "$preview" 'Preview Orchard'
check_library "$preview" 'Preview Orchard' v6
adb shell wm user-rotation free

adb install -r -g candidate.apk
open_screen "$stable" 'Stable Harbour'
check_library "$stable" 'Stable Harbour' v6
check_library "$preview" 'Preview Orchard' v6

# Reuse only the disposable candidate's package for an active reader session.
# The previously checked Preview remains installed with its own independent data.
# Leave room for the Find keyboard and the matching paragraph together.
adb shell wm user-rotation lock 0
adb shell wm size 1400x1600
adb shell wm density 200
adb shell pm clear "$stable"
seed_library "$stable" 'Recovery Bay' candidate.apk
open_screen "$stable" 'The second lantern is lit'
# A temporary Find result must not become the saved chapter or add a visit.
PYTHONPATH="$(dirname "$fixture")" python3 -u - <<'PY'
from documents import find, shell, tap
tap("Find")
find("Close find")
shell("input", "text", "afternoon")
find("A quiet afternoon.")
tap("Close find")
find("The second lantern is lit.")
PY
adb shell wm user-rotation lock 1
sleep 2
open_screen "$stable" 'The second lantern is lit'
adb shell input keyevent KEYCODE_HOME
sleep 1
check_library "$stable" 'Recovery Bay' v6 workspace
adb shell wm user-rotation free
open_screen "$stable" 'The second lantern is lit'
check_library "$stable" 'Recovery Bay' v6 workspace
