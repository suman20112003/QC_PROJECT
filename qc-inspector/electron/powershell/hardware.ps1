# QC Inspector - approved script: full hardware inventory (read-only, no admin needed).
# Each section is independent: a failure is recorded in "errors" and the rest still runs.
# Outputs one JSON object.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$errors = @{}
function Section([string]$name, [scriptblock]$block) {
  try { & $block } catch { $script:errors[$name] = $_.Exception.Message; $null }
}
function S($v) { if ($null -eq $v) { $null } else { ([string]$v).Trim() } }

$system = Section 'system' {
  $cs   = Get-CimInstance Win32_ComputerSystem
  $enc  = Get-CimInstance Win32_SystemEnclosure | Select-Object -First 1
  $bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
  $bb   = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
  $prod = Get-CimInstance Win32_ComputerSystemProduct | Select-Object -First 1
  [pscustomobject]@{
    manufacturer   = S $cs.Manufacturer
    model          = S $cs.Model
    serial         = S $bios.SerialNumber
    asset_tag      = S $enc.SMBIOSAssetTag
    board_serial   = S $bb.SerialNumber
    board_product  = S $bb.Product
    uuid           = S $prod.UUID
    chassis_types  = @($enc.ChassisTypes | ForEach-Object { [int]$_ })
    pc_system_type = [int]$cs.PCSystemType
    machine_name   = S $env:COMPUTERNAME
  }
}

$cpu = Section 'cpu' {
  @(Get-CimInstance Win32_Processor | ForEach-Object {
    [pscustomobject]@{
      name          = S $_.Name
      manufacturer  = S $_.Manufacturer
      cores         = [int]$_.NumberOfCores
      threads       = [int]$_.NumberOfLogicalProcessors
      max_clock_mhz = [int]$_.MaxClockSpeed
      socket        = S $_.SocketDesignation
    }
  })
}

$ram = Section 'ram' {
  $arr = Get-CimInstance Win32_PhysicalMemoryArray | Where-Object { $_.Use -eq 3 } | Select-Object -First 1
  [pscustomobject]@{
    total_slots = if ($arr) { [int]$arr.MemoryDevices } else { $null }
    modules = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
      [pscustomobject]@{
        slot         = S $_.DeviceLocator
        capacity_mb  = [int64]([int64]$_.Capacity / 1MB)
        speed_mhz    = [int]$_.Speed
        configured_mhz = [int]$_.ConfiguredClockSpeed
        manufacturer = S $_.Manufacturer
        part_number  = S $_.PartNumber
        serial       = S $_.SerialNumber
      }
    })
  }
}

$disks = Section 'disks' {
  @(Get-PhysicalDisk | ForEach-Object {
    [pscustomobject]@{
      name          = S $_.FriendlyName
      serial        = S $_.SerialNumber
      media_type    = S $_.MediaType
      bus_type      = S $_.BusType
      size_gb       = [math]::Round([double]$_.Size / 1GB, 1)
      health_status = S $_.HealthStatus
      operational   = S (($_.OperationalStatus) -join ', ')
    }
  })
}

$battery = Section 'battery' {
  $b = Get-CimInstance Win32_Battery | Select-Object -First 1
  if (-not $b) { return [pscustomobject]@{ present = $false } }
  $design = $null; $full = $null; $cycles = $null; $source = $null
  # 1) Battery report (works without admin on Windows 8+)
  try {
    $xml = Join-Path $env:TEMP ("qc-battery-" + [guid]::NewGuid().ToString() + ".xml")
    & powercfg.exe /batteryreport /xml /output $xml | Out-Null
    [xml]$r = Get-Content -LiteralPath $xml -Raw
    Remove-Item -LiteralPath $xml -Force -ErrorAction SilentlyContinue
    $bat = @($r.BatteryReport.Batteries.Battery)[0]
    if ($bat) {
      $design = [int64]$bat.DesignCapacity
      $full   = [int64]$bat.FullChargeCapacity
      $cycles = if ($bat.CycleCount) { [int]$bat.CycleCount } else { $null }
      $source = 'batteryreport'
    }
  } catch { $script:errors['battery_report'] = $_.Exception.Message }
  # 2) Fallback: root\wmi classes
  if (-not $design) {
    try {
      $design = [int64](Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData | Select-Object -First 1).DesignedCapacity
      $full   = [int64](Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity | Select-Object -First 1).FullChargedCapacity
      $cycles = [int](Get-CimInstance -Namespace root\wmi -ClassName BatteryCycleCount | Select-Object -First 1).CycleCount
      $source = 'wmi'
    } catch { $script:errors['battery_wmi'] = $_.Exception.Message }
  }
  [pscustomobject]@{
    present             = $true
    name                = S $b.Name
    charge_pct          = [int]$b.EstimatedChargeRemaining
    status_code         = [int]$b.BatteryStatus      # 1 = discharging, 2 = on AC
    design_mwh          = $design
    full_charge_mwh     = $full
    cycle_count         = $cycles
    source              = $source
  }
}

$gpu = Section 'gpu' {
  @(Get-CimInstance Win32_VideoController | ForEach-Object {
    [pscustomobject]@{
      name           = S $_.Name
      vram_mb        = if ($_.AdapterRAM) { [int64]([uint32]$_.AdapterRAM / 1MB) } else { $null }  # capped at 4 GB by WMI
      driver_version = S $_.DriverVersion
      driver_date    = if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }
      status         = S $_.Status
      resolution     = if ($_.CurrentHorizontalResolution) { "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)" } else { $null }
    }
  })
}

$network = Section 'network' {
  @(Get-NetAdapter -Physical -IncludeHidden | Where-Object { $_.HardwareInterface } | ForEach-Object {
    [pscustomobject]@{
      name        = S $_.Name
      description = S $_.InterfaceDescription
      media       = S $_.PhysicalMediaType     # 'Native 802.11', '802.3', 'BlueTooth', ...
      status      = S $_.Status                # Up, Disconnected, Disabled, Not Present
      link_mbps   = if ($_.Status -eq 'Up' -and $_.ReceiveLinkSpeed) { [int64]($_.ReceiveLinkSpeed / 1000000) } else { $null }
      mac         = S $_.MacAddress
    }
  })
}

function Devices([string[]]$classes) {
  @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $classes -contains $_.Class } | ForEach-Object {
    [pscustomobject]@{ name = S $_.FriendlyName; class = S $_.Class; status = S $_.Status; problem = [int]$_.ConfigManagerErrorCode; instance_id = S $_.InstanceId }
  })
}
$bluetooth = Section 'bluetooth' { Devices @('Bluetooth') }
$camera    = Section 'camera'    { Devices @('Camera', 'Image') }
$audio     = Section 'audio'     { Devices @('AudioEndpoint', 'MEDIA') }
# Touch screen: Windows lists it as a HID device named "HID-compliant touch screen".
$touch     = Section 'touch' {
  @(Get-PnpDevice -PresentOnly -Class HIDClass -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'touch ?screen' } | ForEach-Object {
    [pscustomobject]@{ name = S $_.FriendlyName; class = S $_.Class; status = S $_.Status; problem = [int]$_.ConfigManagerErrorCode; instance_id = S $_.InstanceId }
  })
}
$fingerprint = Section 'fingerprint' { Devices @('Biometric') }

$drivers = Section 'drivers' {
  @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -and $_.ConfigManagerErrorCode -ne 0 } | ForEach-Object {
    [pscustomobject]@{ name = S $(if ($_.Name) { $_.Name } else { $_.DeviceID }); code = [int]$_.ConfigManagerErrorCode; class = S $_.PNPClass }
  })
}

$os = Section 'os' {
  $o = Get-CimInstance Win32_OperatingSystem
  $bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
  $lic = $null
  try {
    $p = Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" | Select-Object -First 1
    if ($p) { $lic = [int]$p.LicenseStatus }   # 1 = licensed
  } catch { $script:errors['activation'] = $_.Exception.Message }
  $dv = $null
  try { $dv = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion } catch {}
  [pscustomobject]@{
    caption        = S $o.Caption
    version        = S $o.Version
    display_version= S $dv
    build          = S $o.BuildNumber
    architecture   = S $o.OSArchitecture
    install_date   = if ($o.InstallDate) { $o.InstallDate.ToString('yyyy-MM-dd') } else { $null }
    license_status = $lic
    activated      = if ($null -eq $lic) { $null } else { $lic -eq 1 }
    bios_vendor    = S $bios.Manufacturer
    bios_version   = S $bios.SMBIOSBIOSVersion
    bios_date      = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }
  }
}

[pscustomobject]@{
  schema    = 1
  captured  = (Get-Date).ToString('s')
  system    = $system
  cpu       = $cpu
  ram       = $ram
  disks     = $disks
  battery   = $battery
  gpu       = $gpu
  network   = $network
  bluetooth = $bluetooth
  camera    = $camera
  audio     = $audio
  touch     = $touch
  fingerprint = $fingerprint
  drivers   = $drivers
  os        = $os
  errors    = $errors
} | ConvertTo-Json -Depth 6 -Compress
