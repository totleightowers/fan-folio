#!/usr/bin/env bash
# Build from an isolated tree. Neither the test interceptor nor its controls
# exist in the app sources used by the release workflow.
set -euo pipefail
root=$(mktemp -d)
git archive HEAD app android tools package.json | tar -x -C "$root"
src="$root/android/src/org/fanfolio"
cp test/android-background/FixtureArchive.java "$src/"
sed -i '/return new OkHttpClient.Builder()/a\            .addInterceptor(new FixtureArchive())' "$src/ArchiveHttp.java"
sed -i '/web = new WebView(viewContext);/a\        FixtureArchive.bind(web);' "$src/FolioRuntime.java"
test "$(grep -c 'addInterceptor(new FixtureArchive())' "$src/ArchiveHttp.java")" = 1
test "$(grep -c 'FixtureArchive.bind(web)' "$src/FolioRuntime.java")" = 1
export KEYSTORE="$root/temporary.jks" FOLIO_VERSION=6.0.0-alpha.1
export OUT="${RUNNER_TEMP:?}/offline.apk"
bash "$root/android/build.sh"
