set windows-shell := ["powershell.exe", "-NoLogo", "-NoProfile", "-Command"]

dev:
    npm run dev

check:
    npm run typecheck
    npm run lint
    npm test
    npm run build

# Merge develop into main, then build and upload dist/ to FTPS_REMOTE_DIR (set in .env).
# Flags: --dry --verify --full --prune --verbose
[windows]
deploy *args:
    if ((git rev-parse --abbrev-ref HEAD) -ne 'develop') { Write-Error 'run deploy from the develop branch'; exit 1 }
    if (git status --porcelain) { Write-Error 'commit your changes first'; exit 1 }
    guru merge main; if ($LASTEXITCODE) { exit $LASTEXITCODE }
    if ((git rev-parse --abbrev-ref HEAD) -ne 'develop') { Write-Error 'expected to be back on develop after merge'; exit 1 }
    node scripts/ftps-upload.mjs --build {{args}}

# Merge develop into main, then build and upload dist/ to FTPS_REMOTE_DIR (set in .env).
# Flags: --dry --verify --full --prune --verbose
[unix]
deploy *args:
    if [ "$(git rev-parse --abbrev-ref HEAD)" != develop ]; then echo 'run deploy from the develop branch' >&2; exit 1; fi
    changes="$(git status --porcelain)" || exit; if [ -n "$changes" ]; then echo 'commit your changes first' >&2; exit 1; fi
    guru merge main
    if [ "$(git rev-parse --abbrev-ref HEAD)" != develop ]; then echo 'expected to be back on develop after merge' >&2; exit 1; fi
    node scripts/ftps-upload.mjs --build {{args}}

[windows]
ftps-login:
    node scripts/ftps-upload.mjs --login

[unix]
ftps-login:
    @echo 'ftps-login needs Windows (DPAPI); set FTPS_PASSWORD in the environment instead' >&2; exit 1
