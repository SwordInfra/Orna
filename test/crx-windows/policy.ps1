param([ValidateSet('apply','remove')][string]$Mode,[string]$PolicyFile,[string]$Evidence)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/cleanup-state.ps1"
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable Windows CI runner only' }
$policy = Get-Content -Raw -LiteralPath $PolicyFile | ConvertFrom-Json
if ($policy.browser -notin @('edge','chrome')) { throw 'Invalid test browser' }
$base = if ($policy.browser -eq 'edge') { 'SOFTWARE\Policies\Microsoft\Edge' } else { 'SOFTWARE\Policies\Google\Chrome' }
$keys = @('ExtensionInstallSources','ExtensionInstallAllowlist')
$marker = Join-Path $Evidence 'registry-created.json'
function Write-Stage([string]$Stage) {
 Add-Content -LiteralPath (Join-Path $Evidence 'policy-apply-stages.txt') -Value ("{0:o} {1}" -f [DateTime]::UtcNow,$Stage)
}
if ($Mode -eq 'apply') {
 Write-Stage 'computer-system'
 $computer = Get-CimInstance Win32_ComputerSystem
 Write-Stage 'operating-system'
 $os = Get-CimInstance Win32_OperatingSystem
 Write-Stage 'device-registration'
 $status = (& dsregcmd.exe /status | Out-String)
 if ($LASTEXITCODE -ne 0) { throw 'Device registration status unavailable' }
 Write-Stage 'scheduled-tasks'
 $enrollment = [ordered]@{os=$os.Caption;version=$os.Version;productType=$os.ProductType;partOfDomain=$computer.PartOfDomain;domainJoined=($status -match '(?im)^\s*DomainJoined\s*:\s*YES');azureAdJoined=($status -match '(?im)^\s*AzureAdJoined\s*:\s*YES');workplaceJoined=($status -match '(?im)^\s*WorkplaceJoined\s*:\s*YES');mdmTasks=@(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {$_.TaskPath -like '\Microsoft\Windows\EnterpriseMgmt\*'}).Count}
 Write-Stage 'enrollment-checked'
 $enrollment | ConvertTo-Json | Set-Content (Join-Path $Evidence 'enrollment.json')
 if ($enrollment.partOfDomain -or $enrollment.domainJoined -or $enrollment.azureAdJoined -or $enrollment.workplaceJoined -or $enrollment.mdmTasks -gt 0 -or $status -notmatch '(?im)^\s*DomainJoined\s*:\s*NO') { throw 'Runner is managed or domain status unknown' }
 Write-Stage 'check-existing-policy'
 foreach ($key in @($keys + @('ExtensionSettings','ExtensionInstallForcelist','ExtensionInstallBlocklist'))) {
  foreach ($hive in @('HKCU','HKLM')) {
   if (Test-Path "${hive}:\$base\$key") { throw "Existing policy: $hive/$key; refuse overwrite" }
   $existing = Get-ItemProperty -LiteralPath "${hive}:\$base" -ErrorAction SilentlyContinue
   if ($null -ne $existing -and $existing.PSObject.Properties.Name -contains $key) { throw "Existing policy value: $hive/$key" }
  }
 }
 Write-Stage 'write-test-policy'
 Write-CleanupState $marker @()
 $created = @()
 foreach ($key in $keys) {
  $path = "HKCU:\$base\$key"
  New-Item -Path $path -Force | Out-Null
  $created += $key
  Write-CleanupState $marker $created
  $i=1
  foreach ($value in $policy.$key) {
   New-ItemProperty -LiteralPath $path -Name "$i" -Value $value -PropertyType String -ErrorAction Stop | Out-Null
   $i++
  }
 }
 Write-Stage 'complete'
} else {
 if (-not (Test-Path $marker)) { exit 0 }
 $created = @(Read-CleanupState $marker $keys)
 foreach ($key in $created) {
  if ($key -notin $keys) { throw 'Unexpected cleanup key' }
  $path = "HKCU:\$base\$key"
  if (-not (Test-Path $path)) { continue }
  $item = Get-Item -LiteralPath $path
  if ($item.SubKeyCount -ne 0) { throw 'Unexpected registry subkeys; refuse cleanup' }
  foreach ($name in $item.GetValueNames()) {
   $index=0
   if (-not [int]::TryParse($name,[ref]$index) -or $index -lt 1 -or $index -gt @($policy.$key).Count -or $item.GetValue($name) -cne @($policy.$key)[$index-1]) { throw 'Unexpected registry value; refuse cleanup' }
  }
  Remove-Item -LiteralPath $path
  if (Test-Path $path) { throw 'Test policy cleanup not complete' }
 }
 Remove-Item -LiteralPath $marker
}
