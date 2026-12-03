$ErrorActionPreference='Stop'
. "$PSScriptRoot/cleanup-state.ps1"
$allowed=@('ExtensionInstallSources','ExtensionInstallAllowlist')
$path=Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()+'.json')
try{
 foreach($n in 0,1,2){
  $expected=@($allowed | Select-Object -First $n)
  Write-CleanupState $path $expected
  $actual=@(Read-CleanupState $path $allowed)
  if($actual.Count -ne $expected.Count){throw "Wrong count: $n"}
  for($i=0;$i -lt $n;$i++){if($actual[$i] -cne $expected[$i]){throw 'Wrong key'}}
 }
 foreach($bad in @('{"keys":["Unknown"]}','{"keys":["ExtensionInstallSources","ExtensionInstallSources"]}','{"keys":"ExtensionInstallSources"}','{"keys":[["ExtensionInstallSources"]]}','{}')){
  Set-Content -LiteralPath $path -Value $bad
  $rejected=$false
  try{Read-CleanupState $path $allowed | Out-Null}catch{$rejected=$true}
  if(-not $rejected){throw "Unexpectedly accepted invalid marker: $bad"}
 }
 'Cleanup marker tests passed'
}finally{Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue}
