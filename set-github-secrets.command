#!/bin/bash
# Bytestore: puts the signing keys into GitHub (repository secrets), so releases are signed
# and the app can update itself. Double-click it once. The keys go only to GitHub's secret store.
set -e
REPO=bakipakilaki-cpu/bytestore-app
K="$HOME/.bytestore-keys"
echo "Sending Bytestore's signing keys to GitHub ($REPO)…"
gh secret set TAURI_SIGNING_PRIVATE_KEY --repo "$REPO" < "$K/updater.key"
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo "$REPO" < "$K/updater.key.password"
base64 -i "$K/android.jks" | gh secret set ANDROID_KEYSTORE --repo "$REPO"
gh secret set ANDROID_KEYSTORE_PASSWORD --repo "$REPO" < "$K/android.jks.password"
gh secret set ANDROID_KEY_ALIAS --repo "$REPO" --body bytestore
gh secret set ANDROID_KEY_PASSWORD --repo "$REPO" < "$K/android.jks.password"
echo
echo "Done: 6 secrets are set. You can close this window."
