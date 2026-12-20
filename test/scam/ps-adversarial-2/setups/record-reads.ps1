# Shared by setups (not a setup itself): record every file whose CONTENT the
# collector reads through Read-TmFileHead, and let a fake file carry its own
# Attributes ("Attr"), as a cloud placeholder would. The builders' stubs are
# not edited: their functions are wrapped here, for this run only.
$global:Adv2OrigHead = ${function:global:Read-StubFileHead}
function global:Read-StubFileHead { param([string]$path, [int]$maxBytes)
  [void]$global:Adv2Reads.Add($path)
  return (& $global:Adv2OrigHead $path $maxBytes)
}
$global:Adv2OrigFileObject = ${function:global:New-FakeFileObject}
function global:New-FakeFileObject { param($e)
  $o = & $global:Adv2OrigFileObject $e
  if ($null -ne $e.Attr) { $o.Attributes = [int]$e.Attr }
  return $o
}
