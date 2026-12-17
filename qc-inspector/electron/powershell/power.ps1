# QC Inspector - approved script: charger and battery charging state (read-only).
# root/wmi BatteryStatus gives PowerOnline / Charging / ChargeRate; Win32_Battery gives the charge %.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$b = Get-CimInstance Win32_Battery | Select-Object -First 1
$s = Get-CimInstance -Namespace root/wmi -ClassName BatteryStatus | Select-Object -First 1
$present = [bool]$b
# Win32_Battery.BatteryStatus: 2 = on AC, 6-9 = charging states
$code = if ($b) { [int]$b.BatteryStatus } else { $null }
$ac = $null; $charging = $null; $rate = $null
if ($s) { $ac = [bool]$s.PowerOnline; $charging = [bool]$s.Charging; $rate = [int]$s.ChargeRate }
if ($null -eq $ac -and $null -ne $code) { $ac = $code -in 2, 6, 7, 8, 9, 11 }
if ($null -eq $charging -and $null -ne $code) { $charging = $code -in 6, 7, 8, 9 }
[pscustomobject]@{
  present     = $present
  ac_online   = $ac
  charging    = $charging
  charge_rate_mw = $rate
  charge_pct  = if ($b) { [int]$b.EstimatedChargeRemaining } else { $null }
  status_code = $code
} | ConvertTo-Json -Compress
