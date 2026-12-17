@echo off
setlocal EnableExtensions
rem TM Toolset - boot repair, console version.
rem Runs the same engine as the app (bootrepair.ps1 next to this file) with the
rem PowerShell of the RUNNING system only. If this system has no PowerShell
rem (some rescue sticks), it prints the manual steps and runs nothing.
rem Start it with the word manual to see the manual steps anyway.
title TM Toolset - boot repair
if /i "%~1"=="manual" goto manual
rem Never guess where Windows is: without SystemRoot (on SystemDrive) the path
rem below could point at the customer's own disk. Show the manual steps instead.
if not defined SystemRoot goto manual
if not defined SystemDrive goto manual
if /i not "%SystemRoot:~0,2%"=="%SystemDrive%" goto manual
set "TMPS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%TMPS%" goto manual
if not exist "%~dp0bootrepair.ps1" goto manual
"%TMPS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0bootrepair.ps1" -Mode console
echo.
pause
exit /b 0

:manual
echo.
echo TM Toolset - boot repair: manual steps
echo ======================================
echo PowerShell is not part of this system, so nothing will be run for you.
echo Type these commands yourself, in this order. Read each warning first.
echo.
echo   1. diskpart
echo   2. list vol
echo        Find the Windows volume: NTFS, large, it holds a Windows folder.
echo        Find the boot partition: FAT32, about 100 to 500 MB, often labelled
echo        SYSTEM, with no letter. It MUST be on the SAME disk as Windows.
echo        Check with: select vol N  then  detail vol  - the disk number is shown.
echo        Never pick the Ventoy or Medicat stick, VTOYEFI, or the TM Toolset stick.
echo   3. select vol N          (N = the boot partition from step 2)
echo   4. assign letter=W       (use any letter that list vol shows as FREE)
echo   5. exit
echo   6. bcdboot C:\Windows /s W: /f UEFI
echo        Replace C: with the Windows volume's letter and W: with your letter.
echo        Always keep /s W: - without it bcdboot writes to the wrong place.
echo        Old BIOS PC with no FAT32 boot partition: use /f BIOS and the
echo        active partition instead.
echo   7. diskpart
echo   8. select vol N          (the same boot partition)
echo   9. remove letter=W
echo  10. exit
echo  11. When Windows starts, open Command Prompt as administrator and type
echo        reagentc /disable, then reagentc /enable. That switches Windows
echo        recovery back on: reagentc /info should then say Enabled.
echo.
echo If the drive is failing (Drive Health in TM Toolset, or the PC is slow and
echo freezing), copy the customer's data off first: these steps write to it.
echo Do not format anything unless you are sure. If bcdboot says it failed to
echo copy boot files, the boot partition may be full or damaged.
echo.
pause
exit /b 0
