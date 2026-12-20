# accounts, scam-pc: Chrome's Secure Preferences cannot be parsed (here it is
# cut short, as a file Chrome was writing at the moment it is read would be).
# The unpacked "QB Help" extension at C:\qb-help\ext is listed ONLY there.
$sp = ($Prof + '\AppData\Local\Google\Chrome\User Data\Default\Secure Preferences').ToLowerInvariant()
$e = $global:TmFake.Fs[$sp]
if (-not $e) { throw 'setup: the fixture has no Secure Preferences file' }
$t = [Text.Encoding]::UTF8.GetString([byte[]]$e.Bytes)
$e.Bytes = [Text.Encoding]::UTF8.GetBytes($t.Substring(0, $t.Length - 3))
$e.Length = [long]$e.Bytes.Length
