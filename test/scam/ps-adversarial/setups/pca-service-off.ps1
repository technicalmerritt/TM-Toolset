# ADV-07. The service that writes the "programs opened" files (PcaSvc) is
# disabled, and the files left behind stop three months before the chosen
# date. The record is off: "nothing new was opened" would be a guess.
Add-FakeKey 'HKLM\SYSTEM\CurrentControlSet\Services\PcaSvc' @{ Type = 32; Start = 4; ImagePath = '%SystemRoot%\system32\svchost.exe -k LocalSystemNetworkRestricted -p' }
$latin = [Text.Encoding]::GetEncoding(28591)
$old = "C:\Program Files\Office Suite\write.exe|2026-09-01 09:00:00.000`r`n" + "C:\Program Files\Photo Viewer\view.exe|2026-09-03 10:30:00.000`r`n"
$global:TmFake.Fs['c:\windows\appcompat\pca\pcaapplaunchdic.txt'].Bytes = $latin.GetBytes($old)
$global:TmFake.Fs['c:\windows\appcompat\pca\pcageneraldb0.txt'].Bytes = (New-Object byte[] 0)
