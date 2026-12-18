# Generates gitignored config.js from .env so the Chrome extension can load GEMINI_API_KEY
# without committing secrets to git or printing the key to the console.
param(
  [string]$EnvPath = (Join-Path $PSScriptRoot '.env'),
  [string]$OutPath = (Join-Path $PSScriptRoot 'config.js')
)

if (-not (Test-Path -LiteralPath $EnvPath)) {
  Write-Error "Missing .env file at $EnvPath. Copy .env.example to .env and add your GEMINI_API_KEY."
  exit 1
}

$line = Get-Content -LiteralPath $EnvPath | Where-Object { $_ -match '^\s*GEMINI_API_KEY\s*=' } | Select-Object -First 1
if (-not $line) {
  Write-Error "GEMINI_API_KEY not found in $EnvPath."
  exit 1
}

$value = ($line -replace '^\s*GEMINI_API_KEY\s*=\s*', '').Trim()
if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
  $value = $value.Substring(1, $value.Length - 2)
}

if (-not $value) {
  Write-Error "GEMINI_API_KEY in $EnvPath is empty."
  exit 1
}

$escaped = $value.Replace('\', '\\').Replace("'", "\'")
$content = @"
// Auto-generated from .env by sync-env.ps1. DO NOT COMMIT (gitignored).
export const GEMINI_API_KEY = '$escaped';
"@

Set-Content -LiteralPath $OutPath -Value $content -Encoding UTF8 -NoNewline
Write-Output "Updated $OutPath from $EnvPath (key redacted)."
