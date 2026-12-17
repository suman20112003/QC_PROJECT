# QC Inspector - approved script: highest temperature reported by Windows (read-only).
# The performance-counter source works without admin; MSAcpi_ThermalZoneTemperature is tried as a fallback.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$temps = @()
$zones = Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation
foreach ($z in $zones) { if ($z.Temperature -gt 200) { $temps += [math]::Round($z.Temperature - 273.15, 1) } }
if ($temps.Count -eq 0) {
  $acpi = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature
  foreach ($z in $acpi) { if ($z.CurrentTemperature -gt 2000) { $temps += [math]::Round($z.CurrentTemperature / 10 - 273.15, 1) } }
}
$max = $null
if ($temps.Count -gt 0) { $max = ($temps | Measure-Object -Maximum).Maximum }
[pscustomobject]@{ max_c = $max; zones = $temps.Count } | ConvertTo-Json -Compress
