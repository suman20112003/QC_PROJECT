# QC Inspector - approved script: fingerprint quick check (no set-up, nothing is saved).
# Uses the Windows Biometric Framework "locate sensor" call: it returns as soon as a finger
# touches the reader. No Windows Hello set-up, no enrolled finger and no admin rights are needed.
# Windows only gives fingerprint events to the window in front, so a small window asks for the touch.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
public static class QcFinger {
  [DllImport("winbio.dll")] static extern int WinBioOpenSession(uint factor, uint pool, uint flags, IntPtr units, IntPtr unitCount, IntPtr db, out uint session);
  [DllImport("winbio.dll")] static extern int WinBioLocateSensor(uint session, out uint unitId);
  [DllImport("winbio.dll")] static extern int WinBioCancel(uint session);
  [DllImport("winbio.dll")] static extern int WinBioCloseSession(uint session);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);

  public static string Run(int timeoutMs) {
    uint session;
    // 8 = fingerprint, 1 = system pool, 0 = default flags, (GUID*)1 = default database
    int hr = WinBioOpenSession(8, 1, 0, IntPtr.Zero, IntPtr.Zero, new IntPtr(1), out session);
    if (hr != 0) return "open:" + ((uint)hr).ToString("X8");
    var form = new Form();
    form.Text = "QC Inspector - fingerprint check";
    form.Width = 440; form.Height = 170;
    form.StartPosition = FormStartPosition.CenterScreen;
    form.TopMost = true; form.FormBorderStyle = FormBorderStyle.FixedDialog;
    form.MinimizeBox = false; form.MaximizeBox = false; form.ShowInTaskbar = true;
    var label = new Label();
    label.Text = "Touch the fingerprint sensor now";
    label.Font = new Font("Segoe UI", 14f);
    label.Dock = DockStyle.Fill; label.TextAlign = ContentAlignment.MiddleCenter;
    form.Controls.Add(label);
    form.Show();
    // The app starts PowerShell hidden; Windows applies that to the first window shown, so show it again.
    ShowWindow(form.Handle, 5); SetForegroundWindow(form.Handle); form.Activate();
    uint unit = 0; int result = -1;
    var task = Task.Run(() => { result = WinBioLocateSensor(session, out unit); });
    var watch = Stopwatch.StartNew();
    while (!task.IsCompleted && watch.ElapsedMilliseconds < timeoutMs && form.Visible) {
      Application.DoEvents();
      Thread.Sleep(40);
    }
    string outcome;
    if (!task.IsCompleted) {
      WinBioCancel(session);
      task.Wait(3000);
      outcome = form.Visible ? "timeout" : "closed";
    } else {
      outcome = result == 0 ? "ok:" + unit : "locate:" + ((uint)result).ToString("X8");
    }
    WinBioCloseSession(session);
    form.Close(); form.Dispose();
    return outcome;
  }
}
"@
  $r = [QcFinger]::Run(25000)
  $ok = $r.StartsWith('ok:')
  [pscustomobject]@{
    supported = $true
    ok        = $ok
    outcome   = ($r -split ':')[0]
    code      = if ($r.Contains(':')) { ($r -split ':')[1] } else { $null }
  } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ supported = $false; ok = $false; outcome = 'error'; code = $null; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
