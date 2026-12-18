# Brightness test: dims the built-in screen to 10 %, brightens it to 100 %, then puts it back.
# Fixed levels only; no input from the user.
$ErrorActionPreference = 'Stop'
function Level { [int](Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness }
try { $orig = Level; $m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1 }
catch { [pscustomobject]@{ supported = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress; exit 0 }
$seen = @()
foreach ($lvl in 10, 100) {
  Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$lvl } | Out-Null
  Start-Sleep -Milliseconds 1800
  $seen += Level
}
Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$orig } | Out-Null
[pscustomobject]@{ supported = $true; original = $orig; seen = $seen } | ConvertTo-Json -Compress
