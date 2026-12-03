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
 # Only click a normal confirmation containing a dedicated prompt for the
 # exact test title. The details page's own Remove button is not sufficient.
 $prompts=@($elements | Where-Object {$_.Current.Name -match ('^Remove\s+["\u201c]?'+[regex]::Escape($Title)+'["\u201d]?(?: from (?:Microsoft )?Edge)?\??$')})
 foreach($prompt in $prompts){
  $parent=$prompt
  for($i=0;$i -lt 5 -and $null -ne $parent;$i++){
   $parent=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($parent)
   if($null -eq $parent -or $parent.Current.ProcessId -ne $BrowserPid){break}
   $children=$parent.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
   $buttons=@($children | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -match '^(Remove|Remove extension)$' -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen})
   $cancel=@($children | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.Name -eq 'Cancel'})
   if($buttons.Count -eq 1 -and $cancel.Count -eq 1){
    ($names -join "`n") -replace '(https://[^\s?]+\.r2\.cloudflarestorage\.com/[^\s?]+)\?[^\s]+','$1?[redacted]' | Set-Content (Join-Path $Evidence 'windows-uninstall-confirmation-ui.txt')
    $buttons[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    'Native Remove extension clicked'
    return
   }
  }
 }
}
($names -join "`n") -replace '(https://[^\s?]+\.r2\.cloudflarestorage\.com/[^\s?]+)\?[^\s]+','$1?[redacted]' | Set-Content (Join-Path $Evidence 'windows-uninstall-ui.txt')
