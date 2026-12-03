param([int]$BrowserPid,[string]$Title,[string]$Evidence)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Disposable CI runner only' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$condition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$BrowserPid)
$windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
$names=@()
foreach($window in $windows){
 $elements=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
 $names += @($elements | ForEach-Object {$_.Current.Name} | Where-Object {$_})
 $buttons=@($elements | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -match '^(Add extension|Add Extension)$' -and $_.Current.IsEnabled})
 # Only normal native consent, scoped to the launched browser window and exact test extension.
 if($buttons.Count -eq 1 -and ($names -join ' ') -match [regex]::Escape($Title)){
  $pattern=$buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $pattern.Invoke()
  'Native Add extension clicked'
  break
 }
}
($names -join "`n") -replace '(https://[^\s?]+\.r2\.cloudflarestorage\.com/[^\s?]+)\?[^\s]+','$1?[redacted]' | Set-Content (Join-Path $Evidence 'windows-ui.txt')
