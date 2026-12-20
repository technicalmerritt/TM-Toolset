# accounts, scam-pc: Chrome's Secure Preferences is over the 8 MB cap
# ($PrefsMaxBytes). Real profiles with many extensions and sites reach this.
# The unpacked "QB Help" extension at C:\qb-help\ext is listed ONLY there.
$sp = ($Prof + '\AppData\Local\Google\Chrome\User Data\Default\Secure Preferences').ToLowerInvariant()
$e = $global:TmFake.Fs[$sp]
if (-not $e) { throw 'setup: the fixture has no Secure Preferences file' }
$e.Length = [long](9 * 1024 * 1024)
