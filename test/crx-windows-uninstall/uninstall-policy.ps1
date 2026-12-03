param([ValidateSet('seed','check','cleanup')][string]$Mode,[string]$Evidence)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable CI runner only' }
$base='SOFTWARE\Policies\Microsoft\Edge'
$path="HKCU:\$base"
$name='ShowHomeButton'
$marker=Join-Path $Evidence 'unrelated-policy-created.txt'
function Existing($hive) {
 $item=Get-Item -LiteralPath "${hive}:\$base" -ErrorAction SilentlyContinue
 if($null -eq $item -or $item.GetValueNames() -cnotcontains $name){return $null}
 return $item
}
function Exact($item) {
 return $null -ne $item -and $item.GetValueKind($name) -eq [Microsoft.Win32.RegistryValueKind]::DWord -and $item.GetValue($name) -eq 1
}
if ($Mode -eq 'seed') {
 if ((Test-Path $marker) -or (Existing 'HKCU') -or (Existing 'HKLM')) { throw 'Existing unrelated policy; refuse overwrite' }
 if (-not (Test-Path $path)) { throw 'Expected existing test authorization parent' }
 'ShowHomeButton' | Set-Content -LiteralPath $marker
 New-ItemProperty -LiteralPath $path -Name $name -PropertyType DWord -Value 1 -ErrorAction Stop | Out-Null
 if (-not (Exact (Existing 'HKCU'))) { throw 'Unrelated policy seed failed' }
} elseif ($Mode -eq 'check') {
 if (-not (Test-Path $marker) -or -not (Exact (Existing 'HKCU'))) { throw 'Unrelated policy changed during revocation' }
 foreach ($key in @('ExtensionInstallSources','ExtensionInstallAllowlist')) {
  if (Test-Path "$path\$key") { throw 'Authorization registry policy was not removed' }
 }
} else {
 if (-not (Test-Path $marker)) { exit 0 }
 if ((Get-Content -Raw -LiteralPath $marker).Trim() -cne $name) { throw 'Unknown marker; refuse cleanup' }
 $item=Existing 'HKCU'
 if ($null -ne $item) {
  if (-not (Exact $item)) { throw 'Unrelated policy changed; refuse cleanup' }
  Remove-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop
  if (Existing 'HKCU') { throw 'Unrelated sentinel cleanup incomplete' }
 }
 Remove-Item -LiteralPath $marker
}
