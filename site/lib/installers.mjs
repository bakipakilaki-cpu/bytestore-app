// install.sh (macOS + Linux, POSIX sh) and install.ps1 (Windows PowerShell 5.1+), generated with the
// latest store files baked in. Both are pure ASCII so every shell and `irm | iex` reads them the same way.
import { humanSize } from './util.mjs';

/** POSIX single-quoted string. */
export function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** PowerShell single-quoted string. */
export function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function ascii(text, what) {
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(text)) throw new Error(`${what} must be ASCII`);
  return text;
}

/** Pick a file by kind and arch. Files without arch, or "universal", fit every arch. */
function pick(list, kind, arches) {
  return (list ?? []).find((f) => f.kind === kind && (!f.arch || f.arch === 'universal' || arches.includes(f.arch))) ?? null;
}

function shVars(prefix, f) {
  return [
    `${prefix}_URL=${shQuote(f?.url ?? '')}`,
    `${prefix}_SIZE=${shQuote(f ? String(f.size) : '')}`,
    `${prefix}_SHA256=${shQuote(f?.sha256 ?? '')}`,
    `${prefix}_HUMAN=${shQuote(f ? humanSize(f.size) : '')}`,
  ].join('\n');
}

export function installSh(storeCfg, latest, { site, generated }) {
  const page = storeCfg.page ?? `${site}/get/`;
  const ps1 = `irm ${site}/install.ps1 | iex`;
  if (!latest) {
    return ascii(
      `#!/bin/sh
# Bytestore installer for macOS and Linux:  curl -fsSL ${site}/install.sh | sh
# Generated ${generated}. There is no Bytestore release yet.
echo "Bytestore is not released yet. Coming soon: ${page}" >&2
exit 1
`,
      'install.sh',
    );
  }
  const files = latest.files;
  const macArm = pick(files.macos, 'zip', ['arm64']);
  const macX64 = pick(files.macos, 'zip', ['x64']);
  const linX64 = pick(files.linux, 'appimage', ['x86_64', 'x64']);
  const linArm = pick(files.linux, 'appimage', ['aarch64', 'arm64']);

  const script = `#!/bin/sh
# Bytestore installer for macOS and Linux
#
#   curl -fsSL ${site}/install.sh | sh
#
# Bytestore ${latest.version}, generated ${generated}.
# Downloads Bytestore from GitHub, checks its size and SHA-256 against the values below
# and refuses to install anything that does not match. Installs for this user only.
#   macOS: Bytestore.app goes to /Applications (or ~/Applications if /Applications is not writable).
#          Set BYTESTORE_APPS_DIR to use another folder.
#   Linux: the AppImage goes to ~/.local/share/bytestore/ plus a menu entry.
set -eu

BS_VERSION=${shQuote(latest.version)}
BS_PAGE=${shQuote(page)}
BS_MAC_APP=${shQuote(storeCfg.macApp ?? 'Bytestore.app')}
BS_DESKTOP_ID=${shQuote(storeCfg.linuxDesktopId ?? 'rs.popovicbranko.bytestore.desktop')}

# macOS zip (Apple Silicon / Intel)
${shVars('BS_MAC_ARM64', macArm)}
${shVars('BS_MAC_X64', macX64)}

# Linux AppImage (x86_64 / aarch64)
${shVars('BS_LINUX_X86_64', linX64)}
${shVars('BS_LINUX_AARCH64', linArm)}

say() { printf '%s\\n' "$*"; }
fail() { printf 'Bytestore install failed: %s\\n' "$*" >&2; exit 1; }

check_tools() {
  command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 || fail "curl or wget is needed."
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || command -v openssl >/dev/null 2>&1 ||
    fail "sha256sum, shasum or openssl is needed to check the download."
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fL --proto '=https' --proto-redir '=https' --tlsv1.2 --retry 3 --progress-bar -o "$2" "$1" </dev/null
  else
    wget -q -O "$2" "$1" </dev/null
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    openssl dgst -sha256 -r "$1" | awk '{print $1}'
  fi
}

# verify FILE SIZE SHA256
verify() {
  actual_size=$(wc -c <"$1" | tr -d ' ')
  [ "$actual_size" = "$2" ] || fail "the download has the wrong size ($actual_size bytes, expected $2). Nothing was installed."
  actual_sum=$(sha256_of "$1")
  [ "$actual_sum" = "$3" ] || fail "SHA-256 does not match (expected $3, got $actual_sum). Nothing was installed."
  say "SHA-256 OK."
}

install_macos() {
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64; url=$BS_MAC_ARM64_URL; size=$BS_MAC_ARM64_SIZE; sum=$BS_MAC_ARM64_SHA256; human=$BS_MAC_ARM64_HUMAN
  else
    arch=x64; url=$BS_MAC_X64_URL; size=$BS_MAC_X64_SIZE; sum=$BS_MAC_X64_SHA256; human=$BS_MAC_X64_HUMAN
  fi
  [ -n "$url" ] || fail "there is no Bytestore $BS_VERSION for this Mac ($arch) yet. See $BS_PAGE"

  say "Downloading Bytestore $BS_VERSION for macOS ($human)..."
  download "$url" "$TMP_DIR/Bytestore-macOS.zip" || fail "download failed: $url"
  verify "$TMP_DIR/Bytestore-macOS.zip" "$size" "$sum"

  mkdir "$TMP_DIR/unpacked"
  ditto -x -k "$TMP_DIR/Bytestore-macOS.zip" "$TMP_DIR/unpacked" || fail "could not unpack the zip."
  src="$TMP_DIR/unpacked/$BS_MAC_APP"
  if [ ! -d "$src" ]; then
    src=$(find "$TMP_DIR/unpacked" -maxdepth 2 -type d -name '*.app' | head -n 1)
  fi
  if [ -z "$src" ] || [ ! -d "$src" ]; then fail "no .app found in the zip."; fi
  name=$(basename "$src")

  if [ -n "\${BYTESTORE_APPS_DIR:-}" ]; then
    dest=$BYTESTORE_APPS_DIR
  elif [ -d "$HOME/Applications/$name" ] && [ ! -d "/Applications/$name" ]; then
    dest="$HOME/Applications"
  elif [ -w /Applications ]; then
    dest=/Applications
  else
    dest="$HOME/Applications"
  fi
  mkdir -p "$dest" || fail "cannot create $dest."

  app_name=\${name%.app}
  if pgrep -f "/$name/Contents/MacOS/" >/dev/null 2>&1; then
    say "Closing the running $app_name..."
    osascript -e "tell application \\"$app_name\\" to quit" >/dev/null 2>&1 || pkill -f "/$name/Contents/MacOS/" || true
    sleep 2
  fi
  rm -rf "$dest/$name" || fail "cannot replace $dest/$name."
  ditto "$src" "$dest/$name" || fail "cannot copy the app to $dest."
  say "Installed $dest/$name"
  open "$dest/$name" || say "Open it from $dest."
}

install_linux() {
  case "$(uname -m)" in
    x86_64 | amd64)
      arch=x86_64; url=$BS_LINUX_X86_64_URL; size=$BS_LINUX_X86_64_SIZE; sum=$BS_LINUX_X86_64_SHA256; human=$BS_LINUX_X86_64_HUMAN ;;
    aarch64 | arm64)
      arch=aarch64; url=$BS_LINUX_AARCH64_URL; size=$BS_LINUX_AARCH64_SIZE; sum=$BS_LINUX_AARCH64_SHA256; human=$BS_LINUX_AARCH64_HUMAN ;;
    *)
      arch=$(uname -m); url='' ;;
  esac
  [ -n "$url" ] || fail "there is no Bytestore $BS_VERSION for Linux $arch yet. See $BS_PAGE"

  data_dir="\${XDG_DATA_HOME:-$HOME/.local/share}"
  dir="$data_dir/bytestore"
  app="$dir/Bytestore.AppImage"
  menu_dir="$data_dir/applications"

  say "Downloading Bytestore $BS_VERSION for Linux $arch ($human)..."
  download "$url" "$TMP_DIR/Bytestore.AppImage" || fail "download failed: $url"
  verify "$TMP_DIR/Bytestore.AppImage" "$size" "$sum"

  mkdir -p "$dir" "$menu_dir" || fail "cannot create $dir."
  chmod +x "$TMP_DIR/Bytestore.AppImage"
  mv -f "$TMP_DIR/Bytestore.AppImage" "$app" || fail "cannot write $app."

  # Icon from inside the AppImage, if the AppImage runtime can extract it.
  icon=''
  if (cd "$TMP_DIR" && "$app" --appimage-extract .DirIcon && "$app" --appimage-extract '*.png') </dev/null >/dev/null 2>&1 &&
    cp -L "$TMP_DIR/squashfs-root/.DirIcon" "$dir/bytestore.png" 2>/dev/null; then
    icon="$dir/bytestore.png"
  fi

  {
    echo '[Desktop Entry]'
    echo 'Type=Application'
    echo 'Name=Bytestore'
    echo 'Comment=Install and update apps'
    echo "Exec=\\"$app\\" %u"
    if [ -n "$icon" ]; then echo "Icon=$icon"; fi
    echo 'Terminal=false'
    echo 'Categories=Utility;'
    echo 'MimeType=x-scheme-handler/bytestore;'
    echo 'StartupNotify=true'
  } >"$menu_dir/$BS_DESKTOP_ID" || fail "cannot write $menu_dir/$BS_DESKTOP_ID."
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$menu_dir" >/dev/null 2>&1 || true
  fi

  say "Installed $app"
  say "Start Bytestore from your app menu, or run: \\"$app\\""
  if ! { ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null; } | grep -q 'libfuse\\.so\\.2'; then
    say "If it does not start, install FUSE 2 (Debian/Ubuntu: sudo apt install libfuse2, or libfuse2t64 on Ubuntu 24.04+)."
  fi
}

main() {
  check_tools
  TMP_DIR=$(mktemp -d 2>/dev/null || mktemp -d -t bytestore) || fail "cannot create a temp folder."
  trap 'rm -rf "$TMP_DIR"' EXIT
  trap 'exit 1' HUP INT TERM
  case "$(uname -s)" in
    Darwin) install_macos ;;
    Linux) install_linux ;;
    *) fail "this script is for macOS and Linux. On Windows, in PowerShell: ${ps1}" ;;
  esac
}

main "$@"
`;
  return ascii(script, 'install.sh');
}

export function installPs1(storeCfg, latest, { site, generated }) {
  const page = storeCfg.page ?? `${site}/get/`;
  const sh = `curl -fsSL ${site}/install.sh | sh`;
  if (!latest) {
    return ascii(
      `# Bytestore installer for Windows:  irm ${site}/install.ps1 | iex
# Generated ${generated}. There is no Bytestore release yet.
Write-Host ${psQuote(`Bytestore is not released yet. Coming soon: ${page}`)} -ForegroundColor Yellow
if ($PSCommandPath) { exit 1 } else { $global:LASTEXITCODE = 1 }
`.replace(/\n/g, '\r\n'),
      'install.ps1',
    );
  }
  const f = pick(latest.files.windows, 'exe-installer', ['x64']);
  if (!f) {
    return ascii(
      `# Bytestore installer for Windows:  irm ${site}/install.ps1 | iex
# Generated ${generated}. Bytestore ${latest.version} has no Windows installer.
Write-Host ${psQuote(`Bytestore ${latest.version} has no Windows installer. See ${page}`)} -ForegroundColor Yellow
if ($PSCommandPath) { exit 1 } else { $global:LASTEXITCODE = 1 }
`.replace(/\n/g, '\r\n'),
      'install.ps1',
    );
  }
  const silent = f.silentArgs?.length ? f.silentArgs : ['/S'];
  const script = `# Bytestore installer for Windows (PowerShell 5.1 or newer)
#
#   irm ${site}/install.ps1 | iex
#
# Bytestore ${latest.version}, generated ${generated}.
# Downloads the installer from GitHub, checks its size and SHA-256 against the values below
# and refuses to run anything that does not match. Installs for this user (no admin needed)
# and starts Bytestore.

& {
  $ErrorActionPreference = 'Stop'
  $Version = ${psQuote(latest.version)}
  $Url = ${psQuote(f.url)}
  $Size = ${Number(f.size)}
  $Sha256 = ${psQuote(f.sha256)}
  $SizeText = ${psQuote(humanSize(f.size))}
  $SilentArgs = @(${silent.map(psQuote).join(', ')})
  $DisplayName = ${psQuote(storeCfg.windowsDisplayName ?? 'Bytestore')}
  $ExeName = ${psQuote(storeCfg.windowsExe ?? 'Bytestore.exe')}
  $AsFile = [bool]$PSCommandPath

  function Find-Bytestore {
    $roots = @(
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    )
    foreach ($root in $roots) {
      foreach ($key in @(Get-ChildItem -Path $root -ErrorAction SilentlyContinue)) {
        $item = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
        if (-not $item -or $item.DisplayName -ne $DisplayName) { continue }
        if ($item.DisplayIcon) {
          $c = ($item.DisplayIcon -split ',')[0].Trim().Trim('"')
          if ($c -like '*.exe' -and ([IO.Path]::GetFileName($c) -notlike 'unins*') -and (Test-Path -LiteralPath $c)) { return $c }
        }
        if ($item.InstallLocation) {
          $c = Join-Path $item.InstallLocation.Trim().Trim('"') $ExeName
          if (Test-Path -LiteralPath $c) { return $c }
        }
      }
    }
    foreach ($c in @((Join-Path $env:LOCALAPPDATA "Bytestore\\$ExeName"), (Join-Path $env:LOCALAPPDATA "Programs\\Bytestore\\$ExeName"))) {
      if (Test-Path -LiteralPath $c) { return $c }
    }
    return $null
  }

  $tmp = $null
  $failed = $false
  try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
      throw ${psQuote(`this script is for Windows. On macOS and Linux run: ${sh}`)}
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'Bytestore needs 64-bit Windows.' }
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch { }

    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('bytestore-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null
    $file = Join-Path $tmp ${psQuote(f.name || 'Bytestore-Windows-Setup.exe')}

    Write-Host "Downloading Bytestore $Version ($SizeText)..."
    $oldProgress = $ProgressPreference
    $ProgressPreference = 'SilentlyContinue'
    try {
      Invoke-WebRequest -Uri $Url -OutFile $file -UseBasicParsing
    } finally {
      $ProgressPreference = $oldProgress
    }

    $got = (Get-Item -LiteralPath $file).Length
    if ($got -ne $Size) { throw "the download has the wrong size ($got bytes, expected $Size). Nothing was installed." }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
    if ($hash -ne $Sha256) { throw "SHA-256 does not match (expected $Sha256, got $hash). Nothing was installed." }
    Write-Host 'SHA-256 OK. Installing...'

    $p = Start-Process -FilePath $file -ArgumentList $SilentArgs -PassThru
    $null = $p.Handle
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { throw "the installer stopped with exit code $($p.ExitCode)." }

    $exe = Find-Bytestore
    if ($exe) {
      Start-Process -FilePath $exe
      Write-Host "Bytestore $Version is installed and starting." -ForegroundColor Green
    } else {
      Write-Host "Bytestore $Version is installed. Start it from the Start menu." -ForegroundColor Green
    }
  } catch {
    $failed = $true
    Write-Host ('Bytestore install failed: ' + $_.Exception.Message) -ForegroundColor Red
  } finally {
    if ($tmp -and (Test-Path -LiteralPath $tmp)) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  }
  if ($failed) {
    if ($AsFile) { exit 1 }
    $global:LASTEXITCODE = 1
  }
}
`;
  return ascii(script.replace(/\n/g, '\r\n'), 'install.ps1');
}
