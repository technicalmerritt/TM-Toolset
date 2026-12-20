# ADV-08. A tool log written as two-byte text with no byte-order mark, read
# as UTF-8 (the collector asks for UTF-8 for every log): each letter comes
# back followed by a NUL character. Measured with the real Get-Content in
# PowerShell 7 during the review; here the fake hands the same lines over.
# The log is AnyDesk's ad.trace, which the collector reads through a filter.
function ConvertTo-Wide { param([string]$s) return (($s.ToCharArray() | ForEach-Object { "$_" + [char]0 }) -join '') }
$wide = @(
  (ConvertTo-Wide '   info 2026-12-10 14:10:01.100 front app.session - Incoming session request: Helper (400000002)')
  (ConvertTo-Wide '   info 2026-12-10 14:10:05.200 front app.local_file_transfer - Preparing files in C:\Users\Public')
  (ConvertTo-Wide '   info 2026-12-10 14:10:06.300 front app.ctrl - something else')
)
Add-FakeFile ($Prof + '\AppData\Roaming\AnyDesk\ad.trace') @{ Created = '2026-12-10T14:09:00Z'; Modified = '2026-12-10T14:50:00Z'; Length = 600; Lines = $wide }
