# A JSON object envelope avoids the Windows PowerShell 5.1 behavior of
# emitting an entire top-level JSON array as a single pipeline object.
function Write-CleanupState([string]$Path,[string[]]$Keys){
 ConvertTo-Json -InputObject @{keys=@($Keys)} | Set-Content -LiteralPath $Path
}
function Read-CleanupState([string]$Path,[string[]]$Allowed){
 $state=Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
 if($null -eq $state -or $state.keys -isnot [array]){throw 'Invalid cleanup state'}
 $seen=@()
 foreach($key in $state.keys){
  if($key -isnot [string] -or $key -cnotin $Allowed -or $key -cin $seen){throw 'Unexpected cleanup key'}
  $seen += $key
 }
 # Emit individual strings rather than a nested array.
 foreach($key in $seen){$key}
}
