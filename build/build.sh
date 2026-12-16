#!/usr/bin/env bash
# Build dist/jlpt-n2.apk from app/ (Java + res + www) without the Android SDK.
#
#   bash build/build.sh            # build + verify
#   bash build/build.sh --no-verify
#
# Tools (cached in build/tools/): android-all (Robolectric, API 34) for android.jar,
# dalvik-dx for dexing. Resources are compiled by build/axml.py, the APK is packed,
# aligned and v2-signed by build/apkbuild.py. Signing key: build/keys/ (reused).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
B="$ROOT/build"
APP="$ROOT/app"
TOOLS="$B/tools"
OUT="$B/out"
DIST="$ROOT/dist"
PKG="com.min.jlptn2"
APK="$DIST/jlpt-n2.apk"
SITE="$B/venv/site-packages"     # pip --target dir (the mount has no exec/symlink support)

ANDROID_ALL_VER="14-robolectric-10818077"
ANDROID_JAR="$TOOLS/android-all-$ANDROID_ALL_VER.jar"
ANDROID_SHA1="94b1490a891e9be559aa35c87cd8a0c163f32d83"
DX_JAR="$TOOLS/dalvik-dx-16.0.1.jar"
DX_SHA1="71ac16d1f34143d86440fca923422f9c2e2ac403"
MAVEN="https://repo1.maven.org/maven2"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

fetch() {  # url dest sha1
  local url="$1" dest="$2" sum="$3"
  if [[ -f "$dest" ]] && [[ "$(sha1sum "$dest" | cut -d' ' -f1)" == "$sum" ]]; then return; fi
  log "downloading $(basename "$dest")"
  mkdir -p "$(dirname "$dest")"
  local i
  for i in 1 2 3 4 5 6 7 8; do
    if curl -fsSL -o "$dest.part" "$url"; then
      if [[ "$(sha1sum "$dest.part" | cut -d' ' -f1)" == "$sum" ]]; then
        mv "$dest.part" "$dest"; return
      fi
      echo "checksum mismatch for $url" >&2
    fi
    sleep $((i * 5))   # Maven Central rate-limits (HTTP 429)
  done
  rm -f "$dest.part"; echo "failed to download $url" >&2; exit 1
}

# ---------------------------------------------------------------- 0. tools
# migrate the first manual download name
[[ -f "$TOOLS/android-all-14.jar" && ! -f "$ANDROID_JAR" ]] && mv "$TOOLS/android-all-14.jar" "$ANDROID_JAR"
fetch "$MAVEN/org/robolectric/android-all/$ANDROID_ALL_VER/android-all-$ANDROID_ALL_VER.jar" "$ANDROID_JAR" "$ANDROID_SHA1"
fetch "$MAVEN/com/jakewharton/android/repackaged/dalvik-dx/16.0.1/dalvik-dx-16.0.1.jar" "$DX_JAR" "$DX_SHA1"

FW_IDS="$TOOLS/framework-ids-$ANDROID_ALL_VER.txt"
if [[ ! -s "$FW_IDS" ]]; then
  log "extracting framework resource ids"
  javap -constants -cp "$ANDROID_JAR" 'android.R$attr' 'android.R$style' 'android.R$color' \
    'android.R$drawable' 'android.R$dimen' 'android.R$string' 'android.R$id' 'android.R$layout' \
    'android.R$mipmap' 'android.R$integer' 'android.R$bool' 2>/dev/null > "$FW_IDS.part"
  mv "$FW_IDS.part" "$FW_IDS"
fi

if [[ ! -d "$SITE/PIL" || ! -d "$SITE/androguard" ]]; then
  log "installing Pillow / androguard / apksigtool into $SITE"
  python3 -m pip install -q --disable-pip-version-check --target "$SITE" Pillow androguard apksigtool
fi

# ---------------------------------------------------------------- 1. inputs
if [[ ! -f "$APP/www/index.html" ]]; then
  echo "missing $APP/www/index.html" >&2; exit 1
fi
if [[ ! -f "$APP/res/mipmap-xxxhdpi/ic_launcher.png" || ! -f "$APP/res/mipmap-xxxhdpi/ic_launcher_fg.png" ]]; then
  log "generating launcher icons"
  PYTHONPATH="$SITE" python3 "$B/gen_icon.py" "$APP/res"
fi

rm -rf "$OUT"
mkdir -p "$OUT"/{stage,gen,classes} "$DIST"

# ---------------------------------------------------------------- 2. resources
log "compiling manifest + resources (axml.py)"
python3 "$B/axml.py" --manifest "$APP/AndroidManifest.xml" --res "$APP/res" \
  --framework "$FW_IDS" --package "$PKG" --out "$OUT/stage" --rjava "$OUT/gen"

# ---------------------------------------------------------------- 3. java
log "javac"
find "$APP/src" "$OUT/gen" -name '*.java' | sort > "$OUT/sources.txt"
if ! javac -J-Duser.language=en --release 8 -encoding UTF-8 -Xlint:-options -nowarn \
    -cp "$ANDROID_JAR" -d "$OUT/classes" @"$OUT/sources.txt" > "$OUT/javac.log" 2>&1; then
  grep -v '^Picked up' "$OUT/javac.log" >&2; echo "javac failed" >&2; exit 1
fi
grep -v '^Picked up' "$OUT/javac.log" || true

# ---------------------------------------------------------------- 4. dex
log "dx -> classes.dex"
if ! java -cp "$DX_JAR" com.android.dx.command.Main --dex --min-sdk-version=24 \
    --output="$OUT/classes.dex" "$OUT/classes" > "$OUT/dx.log" 2>&1; then
  grep -v '^Picked up' "$OUT/dx.log" >&2; echo "dx failed" >&2; exit 1
fi
grep -v '^Picked up' "$OUT/dx.log" || true

# ---------------------------------------------------------------- 5. package + sign
log "packaging, aligning, signing (v2)"
python3 "$B/apkbuild.py" --stage "$OUT/stage" --dex "$OUT/classes.dex" \
  --assets "$APP/www" --keys "$B/keys" --out "$APK"

# ---------------------------------------------------------------- 6. verify
if [[ "${1:-}" != "--no-verify" ]]; then
  log "verifying (zip/v2/structure/androguard/apksigtool)"
  PYTHONPATH="$SITE" python3 "$B/verify.py" "$APK"

  log "API-24 lint: recompiling sources against android-all 7.0 (API 24)"
  A24="$TOOLS/android-all-7.0.0_r1-robolectric-r1.jar"
  fetch "$MAVEN/org/robolectric/android-all/7.0.0_r1-robolectric-r1/android-all-7.0.0_r1-robolectric-r1.jar" "$A24" 3aa946712a7f6db7569b8a65f09b49f176ab1a72
  rm -rf "$OUT/api24" && mkdir -p "$OUT/api24"
  if ! javac --release 8 -encoding UTF-8 -nowarn -Xlint:-options -cp "$A24" -d "$OUT/api24" \
      @"$OUT/sources.txt" > "$OUT/api24.log" 2>&1; then
    grep -v '^Picked up' "$OUT/api24.log" >&2
    echo "code uses APIs missing on API 24 (minSdk); guard them or remove them" >&2; exit 1
  fi
  echo "  ok   all framework calls exist on API 24"

  log "widget logic test on the host JVM"
  mkdir -p "$OUT/jvmtest"
  javac -nowarn -encoding UTF-8 -cp "$OUT/classes:$ANDROID_JAR" -d "$OUT/jvmtest" \
    "$B/jvmtest/WidgetLogicTest.java" 2>&1 | grep -v '^Picked up' || true
  java -Dstdout.encoding=UTF-8 -cp "$OUT/jvmtest:$OUT/classes:$ANDROID_JAR" com.min.jlptn2.WidgetLogicTest 2>&1 \
    | grep -v '^Picked up'
  [[ "${PIPESTATUS[0]}" == 0 ]] || { echo "widget logic test failed" >&2; exit 1; }

  log "verifying with Robolectric's port of libandroidfw (AssetManager2 / ResXMLTree)"
  R="$TOOLS/robolectric"
  fetch "$MAVEN/org/robolectric/resources/4.14.1/resources-4.14.1.jar" "$R/resources-4.14.1.jar" 9e5155937c5cf5d6f9099879f12b485ead249ca6
  fetch "$MAVEN/org/robolectric/utils/4.14.1/utils-4.14.1.jar" "$R/utils-4.14.1.jar" 8a69e156d65c68a069c48ee23a8ac5d36b9cbd22
  fetch "$MAVEN/org/robolectric/annotations/4.14.1/annotations-4.14.1.jar" "$R/annotations-4.14.1.jar" 75dc083bf3b04f711fa6246263d5f544968e1163
  fetch "$MAVEN/org/robolectric/pluginapi/4.14.1/pluginapi-4.14.1.jar" "$R/pluginapi-4.14.1.jar" 7b78bf0d46e609608117895acebec19d48593858
  fetch "$MAVEN/com/google/guava/guava/33.3.1-jre/guava-33.3.1-jre.jar" "$R/guava-33.3.1-jre.jar" 852f8b363da0111e819460021ca693cacca3e8db
  fetch "$MAVEN/com/google/guava/failureaccess/1.0.2/failureaccess-1.0.2.jar" "$R/failureaccess-1.0.2.jar" c4a06a64e650562f30b7bf9aaec1bfed43aca12b
  RCP="$(ls "$R"/*.jar | tr '\n' ':')"
  mkdir -p "$OUT/rescheck"
  javac -nowarn -cp "$RCP" -d "$OUT/rescheck" "$B/rescheck/ResCheck.java" 2>&1 | grep -v '^Picked up' || true
  RIDS="$(python3 - "$OUT/gen/com/min/jlptn2/R.java" <<'PY'
import re, sys
cur = None
out = []
for cls, name, val in re.findall(r'class (\w+) \{|int (\w+) = (0x[0-9a-f]+);', open(sys.argv[1]).read()):
    if cls:
        cur = cls
    else:
        out.append('%s/%s=%s' % (cur, name, val))
print(' '.join(out))
PY
)"
  # shellcheck disable=SC2086
  java -Dstdout.encoding=UTF-8 -cp "$RCP:$OUT/rescheck" org.robolectric.res.android.ResCheck "$APK" $RIDS 2>&1 \
    | grep -v '^Picked up'
  [[ "${PIPESTATUS[0]}" == 0 ]] || { echo "libandroidfw check failed" >&2; exit 1; }
fi
log "done: $APK"
