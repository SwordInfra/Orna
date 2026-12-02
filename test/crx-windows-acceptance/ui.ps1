param(
 [Parameter(Mandatory=$true)][string]$Root,
 [Parameter(Mandatory=$true)][string]$Title,
 [Parameter(Mandatory=$true)][int]$BrowserPid,
 [Parameter(Mandatory=$true)][ValidateSet('consent','inspect','screenshot')][string]$Mode,
 [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Name='native-ui'
)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted'){throw 'Disposable GitHub-hosted runner required'}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$screen=[Windows.Forms.Screen]::PrimaryScreen.Bounds
try{
 $bitmap=New-Object Drawing.Bitmap($screen.Width,$screen.Height)
 $graphics=[Drawing.Graphics]::FromImage($bitmap)
 $graphics.CopyFromScreen($screen.Location,[Drawing.Point]::Empty,$screen.Size)
 $bitmap.Save((Join-Path $Root "evidence\$Name.png"),[Drawing.Imaging.ImageFormat]::Png)
}finally{if($graphics){$graphics.Dispose()};if($bitmap){$bitmap.Dispose()}}
if($Mode -eq 'screenshot'){return}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$rootElement=[System.Windows.Automation.AutomationElement]::RootElement
$trueCondition=[System.Windows.Automation.Condition]::TrueCondition
$children=$rootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$trueCondition)
$evidence=@()
foreach($window in $children){
 if($window.Current.ProcessId -ne $BrowserPid){continue}
 $nodes=$window.FindAll([System.Windows.Automation.TreeScope]::Descendants,$trueCondition)
 $all=@($window)+@($nodes)
 $text=@($all | ForEach-Object { try{$_.Current.Name}catch{} } | Where-Object {$_})
 $evidence+=@($text | Select-Object -First 300)
 if($Mode -ne 'consent'){continue}
 # Require the intended extension title and an exact native Add extension button.
 if(!($text | Where-Object {$_ -like "*$Title*"})){continue}
 $buttons=@($all | Where-Object {
  try{$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.Name -match '^Add extension$'}catch{$false}
 })
 if($buttons.Count -eq 1){
  $pattern=$null
  if($buttons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){
   $pattern.Invoke()
   $evidence | Set-Content (Join-Path $Root 'evidence\windows-ui.txt')
   Write-Output 'Native Add extension consent invoked'
   return
  }
 }
}
$evidence | Set-Content (Join-Path $Root 'evidence\windows-ui.txt')
Write-Output 'No matching native consent button'
