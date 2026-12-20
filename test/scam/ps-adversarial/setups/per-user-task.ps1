# ADV-09. A scheduled task that runs as the chosen account and names its
# program with a per-user variable, the way OneDrive's own update task does
# (%localappdata%\Microsoft\OneDrive\OneDriveStandaloneUpdater.exe).
$xml = '<?xml version="1.0" encoding="UTF-16"?><Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">' +
  '<Principals><Principal id="Author"><UserId>' + $Sid + '</UserId><LogonType>InteractiveToken</LogonType></Principal></Principals>' +
  '<Settings><Enabled>true</Enabled></Settings>' +
  '<Actions Context="Author"><Exec><Command>%LOCALAPPDATA%\Helper\helper-task.exe</Command><Arguments>/quiet</Arguments></Exec></Actions></Task>'
Add-FakeFile 'C:\Windows\System32\Tasks\HelperKeepAlive' @{ Text = $xml; Created = '2026-12-10T14:24:00Z'; Modified = '2026-12-10T14:24:00Z' }
Add-FakeFile ($Prof + '\AppData\Local\Helper\helper-task.exe') @{ Created = '2026-12-10T14:23:50Z'; Modified = '2026-12-10T14:23:50Z'; Length = 20480 }
