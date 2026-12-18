#!/usr/bin/env bash
# Installs an old build (versionCode 1) and checks it updates itself to the latest release.
set -u
OUT=emu-out; mkdir -p $OUT
PKG=io.github.gulivan.shashki
adb install -r old.apk
echo "before: $(adb shell dumpsys package $PKG | grep -m1 versionCode)"
# allow installs from the app up front (the settings detour is a manual path)
adb shell appops set $PKG REQUEST_INSTALL_PACKAGES allow
adb logcat -c
adb shell am start -W -n $PKG/.MainActivity

find_tap() { # tap first node whose text matches any of the given labels
  for i in $(seq 1 ${WAIT:-15}); do
    adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
    adb shell cat /sdcard/ui.xml > $OUT/ui.xml
    b=$(python3 - "$@" <<'PY'
import re, sys
xml = open('emu-out/ui.xml', encoding='utf-8').read()
for node in re.findall(r'<node [^>]*>', xml):
    t = re.search(r' text="([^"]*)"', node).group(1)
    if t in sys.argv[1:] or t.upper() in [a.upper() for a in sys.argv[1:]]:
        x1, y1, x2, y2 = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node).groups())
        print((x1 + x2) // 2, (y1 + y2) // 2); break
PY
)
    if [ -n "$b" ]; then echo "tap '$*' at $b"; adb shell input tap $b; return 0; fi
    sleep 2
  done
  echo "NOT FOUND: $*"; return 1
}

ok=1
WAIT=20 find_tap "Обновить" || ok=0          # our dialog
adb exec-out screencap -p > $OUT/1-after-offer.png
sleep 3
adb exec-out screencap -p > $OUT/2-downloading.png
WAIT=40 find_tap "Update" "Обновить" "Install" "Установить" || ok=0   # system installer
sleep 15
adb exec-out screencap -p > $OUT/3-after-install.png
after=$(adb shell dumpsys package $PKG | grep -m1 versionCode)
echo "after: $after"
adb logcat -d > $OUT/logcat.txt
grep -E "ShashkiUpdater|FATAL EXCEPTION" $OUT/logcat.txt | head -20
echo "$after" | grep -q "versionCode=1 " && ok=0
[ $ok = 1 ] && echo "UPDATE CHECK OK" || { echo "UPDATE CHECK FAILED"; exit 1; }
