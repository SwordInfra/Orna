param([Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference = 'Stop'
$version=(Get-Content "$PSScriptRoot/version.txt" -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid native version' }
$base=if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$stage=Join-Path $base ('orna-windows-'+[guid]::NewGuid())
try {
  dotnet publish "$PSScriptRoot/Orna.csproj" -c Release -r win-x64 --self-contained true -p:Version=$version -o $stage
  if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
  $exe=Join-Path $stage 'Orna.exe'
  if ($env:GITHUB_ACTIONS) { $env:ORNA_WINDOWS_UI_ARTIFACTS=Join-Path $env:RUNNER_TEMP "orna-windows-ui" }
  $test=Start-Process -FilePath $exe -ArgumentList '--self-test' -Wait -PassThru
  if ($test.ExitCode -ne 0) { throw "Native tests failed: $($test.ExitCode)" }
  New-Item -ItemType Directory -Force $Output | Out-Null
  $file=Join-Path $Output "Orna-Installer-Windows-$version.exe"
  Copy-Item $exe $file
  $hash=(Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
  Set-Content "$file.sha256" "$hash  Orna-Installer-Windows-$version.exe" -Encoding ascii
} finally { if (Test-Path $stage) { Remove-Item $stage -Recurse -Force } }
