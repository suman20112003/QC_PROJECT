# QC Inspector - approved script: machine identity (read-only).
# Reads IDs used to find the asset in the ERP. Outputs one JSON object.
$ErrorActionPreference = 'SilentlyContinue'

$enc  = Get-CimInstance -ClassName Win32_SystemEnclosure | Select-Object -First 1
$bios = Get-CimInstance -ClassName Win32_BIOS | Select-Object -First 1
$board= Get-CimInstance -ClassName Win32_BaseBoard | Select-Object -First 1
$prod = Get-CimInstance -ClassName Win32_ComputerSystemProduct | Select-Object -First 1
$cs   = Get-CimInstance -ClassName Win32_ComputerSystem | Select-Object -First 1
$batt = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1

[pscustomobject]@{
  asset_tag     = [string]$enc.SMBIOSAssetTag
  serial        = [string]$bios.SerialNumber
  board_serial  = [string]$board.SerialNumber
  uuid          = [string]$prod.UUID
  manufacturer  = [string]$cs.Manufacturer
  model         = [string]$cs.Model
  chassis_types = @($enc.ChassisTypes | ForEach-Object { [int]$_ })
  pc_system_type= [int]$cs.PCSystemType
  has_battery   = [bool]($null -ne $batt)
  machine_name  = [string]$env:COMPUTERNAME
} | ConvertTo-Json -Compress
