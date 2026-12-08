#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Run on Xcode's iOS simulator. No Spotify installation/account is used.
build_root="${RUNNER_TEMP:-/tmp}/classical-ui-contracts-$(date +%s)-$$"
mkdir -p "$build_root/NativeContracts.app"
sdk="$(xcrun --sdk iphonesimulator --show-sdk-path)"
arch="$(uname -m)"
xcrun clang -fobjc-arc -fmodules -Werror -Wall -Wextra -Wno-unused-parameter \
  -target "$arch-apple-ios14.0-simulator" -isysroot "$sdk" \
  -ISources/MITMLyricsStudioC/include -framework Foundation -framework UIKit \
  Sources/MITMLyricsStudioC/NativeClassicalUI.m Tools/ClassicalNativeUIContractTests.m \
  -o "$build_root/NativeContracts.app/NativeContracts"
python3 - "$build_root/NativeContracts.app/Info.plist" <<'PY'
import plistlib,sys
with open(sys.argv[1], 'wb') as f:
    plistlib.dump(dict(CFBundleIdentifier='org.mitmlyrics.classical-native-contracts', CFBundleName='NativeContracts',
        CFBundleExecutable='NativeContracts', CFBundlePackageType='APPL', CFBundleVersion='1',
        CFBundleShortVersionString='9.2.6', MinimumOSVersion='14.0', LSRequiresIPhoneOS=True,
        UILaunchScreen={}), f)
PY
codesign --force --sign - "$build_root/NativeContracts.app"
xcrun simctl list devices available --json > "$build_root/devices.json"
simulator="$(python3 - "$build_root/devices.json" <<'PY'
import json,sys
for runtime,devices in json.load(open(sys.argv[1]))['devices'].items():
    if '.iOS-' not in runtime: continue
    for device in devices:
        if device['name'].startswith('iPhone'):
            print(device['udid']);sys.exit()
raise SystemExit('no available iPhone simulator')
PY
)"
# CI owns this simulator; no physical device is contacted.
xcrun simctl boot "$simulator" || true
xcrun simctl bootstatus "$simulator" -b
xcrun simctl install "$simulator" "$build_root/NativeContracts.app"
for scenario in --normal --missing; do
  xcrun simctl launch --console --terminate-running-process "$simulator" \
    org.mitmlyrics.classical-native-contracts "$scenario" > "$build_root/$scenario.log" 2>&1
  cat "$build_root/$scenario.log"
  grep -q 'CLASSICAL_NATIVE_CONTRACTS_OK' "$build_root/$scenario.log"
done
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString 9.3.0' "$build_root/NativeContracts.app/Info.plist"
codesign --force --sign - "$build_root/NativeContracts.app"
xcrun simctl install "$simulator" "$build_root/NativeContracts.app"
xcrun simctl launch --console --terminate-running-process "$simulator" \
  org.mitmlyrics.classical-native-contracts --unsupported > "$build_root/unsupported.log" 2>&1
cat "$build_root/unsupported.log"
grep -q 'CLASSICAL_NATIVE_CONTRACTS_OK' "$build_root/unsupported.log"
printf 'Native bridge runtime checks passed; logs: %s\n' "$build_root"
