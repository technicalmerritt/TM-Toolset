# ADV-03. The account's Downloads folder has been moved to another folder
# inside the profile (Explorer: Properties, Location), and a program was
# downloaded there during the call. Works with any profile folder name.
$usf = ('HKU\' + $Sid + '\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders')
Add-FakeKey $usf @{
  Desktop = '%USERPROFILE%\OneDrive\Desktop'
  '{374DE290-123F-4565-9164-39C4925E467B}' = '%USERPROFILE%\Stuff\My Downloads'
}
Add-FakeDir ($Prof + '\Stuff\My Downloads')
Add-FakeFile ($Prof + '\Stuff\My Downloads\RemoteHelper.exe') @{ Created = '2026-12-10T14:03:00Z'; Modified = '2026-12-10T14:03:00Z'; Length = 4096 }
