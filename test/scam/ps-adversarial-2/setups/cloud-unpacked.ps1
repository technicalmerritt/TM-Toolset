# accounts, scam-pc: the unpacked extension's folder (C:\qb-help\ext) is a
# cloud folder, and its manifest.json is an online-only placeholder
# (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, 0x400000, plus OFFLINE 0x1000).
# Reading its content would make the sync client download it.
# The fake file object gets an "Attr" override, and every content read is
# recorded in $global:Adv2Reads.
. (Join-Path $PSScriptRoot 'record-reads.ps1')
$m = 'c:\qb-help\ext\manifest.json'
if (-not $global:TmFake.Fs[$m]) { throw 'setup: the fixture has no unpacked manifest' }
$global:TmFake.Fs[$m].Attr = (0x400000 -bor 0x1000 -bor 0x20)
