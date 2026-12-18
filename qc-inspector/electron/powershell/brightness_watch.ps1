# Fn brightness keys: watches the built-in screen brightness for 15 seconds and lists every level seen.
$ErrorActionPreference = 'Stop'
function Level { [int](Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness }
try { $start = Level } catch { [pscustomobject]@{ supported = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress; exit 0 }
$levels = New-Object System.Collections.Generic.List[int]
$levels.Add($start)
$until = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $until) {
  Start-Sleep -Milliseconds 300
  $l = Level
  if ($l -ne $levels[$levels.Count - 1]) { $levels.Add($l) }
}
[pscustomobject]@{ supported = $true; start = $start; levels = @($levels) } | ConvertTo-Json -Compress
