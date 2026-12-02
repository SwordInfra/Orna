param(
 [Parameter(Mandatory=$true)][ValidateSet('apply','cleanup')][string]$Mode,
 [Parameter(Mandatory=$true)][string]$Root
)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted'){throw 'Disposable GitHub-hosted runner required'}
$base='HKCU:\Software\Policies\Microsoft\Edge'
$names=@('ExtensionInstallSources','ExtensionInstallAllowlist')
$journal=Join-Path $Root 'registry-created.json'
if($Mode -eq 'cleanup' -and !(Test-Path $journal)){return}
$plan = Get-Content (Join-Path $Root 'registry-plan.json') -Raw | ConvertFrom-Json
if($Mode -eq 'cleanup'){
 if(Test-Path $journal){
  $created=@(Get-Content $journal -Raw | ConvertFrom-Json)
  foreach($name in $created){
   if($name -notin $names){throw 'Invalid cleanup journal'}
   $path=Join-Path $base $name
   if(!(Test-Path $path)){continue}
   # Never remove policy entries not written by this fixture.
   $key=Get-Item $path
   $expected=@($plan.$name)
   $values=@($key.GetValueNames())
   if($key.SubKeyCount -ne 0 -or $values.Count -gt $expected.Count){throw "Unexpected policy entries: $name"}
   foreach($valueName in $values){
    if($valueName -notmatch '^[1-9][0-9]*$' -or [int]$valueName -gt $expected.Count -or $key.GetValue($valueName) -cne $expected[([int]$valueName)-1]){throw "Unexpected policy value: $name"}
   }
   Remove-Item -LiteralPath $path
  }
  Remove-Item $journal
 }
 return
}
$computer=Get-CimInstance Win32_ComputerSystem
$os=Get-CimInstance Win32_OperatingSystem
$join=(& dsregcmd.exe /status | Out-String)
$joined=@{}
foreach($name in @('AzureAdJoined','EnterpriseJoined','DomainJoined','WorkplaceJoined')){
 $match=[regex]::Match($join,"(?m)^\s*$name\s*:\s*(YES|NO)\s*$")
 if($match.Success){$joined[$name]=$match.Groups[1].Value}
}
$evidence=@{partOfDomain=[bool]$computer.PartOfDomain;os=$os.Caption;version=$os.Version;join=$joined;interactive=[Environment]::UserInteractive;session=(Get-Process -Id $PID).SessionId;scope='HKCU'}
$evidence | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Root 'evidence\windows-environment.json')
if($computer.PartOfDomain -or $joined['DomainJoined'] -ne 'NO' -or $joined['AzureAdJoined'] -ne 'NO' -or $joined['EnterpriseJoined'] -eq 'YES' -or $joined['WorkplaceJoined'] -eq 'YES'){throw 'Runner is not verified unmanaged Windows'}
if(!$evidence.interactive -or $evidence.session -eq 0){throw 'Interactive desktop is not available'}
if(Test-Path $journal){throw 'Existing registry fixture journal'}
foreach($name in $names){
 if((Test-Path (Join-Path $base $name)) -or (Test-Path ('HKLM:\Software\Policies\Microsoft\Edge\'+$name))){throw "Pre-existing policy: $name"}
}
$created=@()
foreach($name in $names){
 $path=Join-Path $base $name
 New-Item -Path $path -Force | Out-Null
 $created+= $name
 ConvertTo-Json -InputObject @($created) | Set-Content $journal
 $entries=@($plan.$name)
 for($i=0;$i -lt $entries.Count;$i++){
  New-ItemProperty -LiteralPath $path -Name ([string]($i+1)) -Value $entries[$i] -PropertyType String | Out-Null
 }
}
$evidence | ConvertTo-Json -Depth 4 -Compress
