# QC Inspector - approved script: disk SMART counters + Wi-Fi networks in range (read-only).
# Reliability counters usually need administrator rights; without them wear is reported as null.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$errors = @{}
function Section([string]$name, [scriptblock]$block) {
  try { & $block } catch { $script:errors[$name] = $_.Exception.Message; $null }
}
function S($v) { if ($null -eq $v) { $null } else { ([string]$v).Trim() } }
function N($v) { if ($null -eq $v) { $null } else { [double]$v } }

$smart = Section 'smart' {
  @(Get-PhysicalDisk | ForEach-Object {
    $d = $_
    $rc = $null
    try { $rc = $d | Get-StorageReliabilityCounter -ErrorAction Stop } catch { $script:errors['smart_counters'] = $_.Exception.Message }
    [pscustomobject]@{
      name            = S $d.FriendlyName
      serial          = S $d.SerialNumber
      media_type      = S $d.MediaType
      health_status   = S $d.HealthStatus
      wear_pct        = if ($rc) { N $rc.Wear } else { $null }
      temperature_c   = if ($rc) { N $rc.Temperature } else { $null }
      power_on_hours  = if ($rc) { N $rc.PowerOnHours } else { $null }
      read_errors     = if ($rc) { N $rc.ReadErrorsUncorrected } else { $null }
      write_errors    = if ($rc) { N $rc.WriteErrorsUncorrected } else { $null }
    }
  })
}

$wifi = Section 'wifi' {
  $out = (& netsh.exe wlan show networks 2>$null) -join "`n"
  $ssids = @([regex]::Matches($out, '(?m)^SSID \d+ : (.*)$') | ForEach-Object { $_.Groups[1].Value.Trim() } | Where-Object { $_ -ne '' })
  [pscustomobject]@{ networks_visible = $ssids.Count; sample = @($ssids | Select-Object -First 5) }
}

[pscustomobject]@{
  schema = 1
  smart  = $smart
  wifi   = $wifi
  admin  = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  errors = $errors
} | ConvertTo-Json -Depth 5 -Compress
