# Adversarial review (safety of the customer's disk and privacy): engine cases
# that prove faults. TEST CODE, never shipped. Loaded by harness.ps1 after
# world.ps1. All data is made up. NOTHING HERE HAS RUN ON WINDOWS.

function ACL { param($At, $Text) return @{ n = 1; t = ((Stamp $At) + ', Info                  CBS    ' + $Text) } }

# The DISM counts must come from this run. The customer's CBS.log is written in
# the customer PC's own clock; a summary block dated AFTER this run started (a
# customer clock that was ahead, or a log from another time zone) is an old
# block, but Read-CbsCounts accepts any line at or after start-60s with no upper
# bound, and it reads the customer's CBS.log BEFORE DISM's own log. Here DISM's
# own log (scratch) says the store was clean; the customer's old future-dated
# block says 5 found, 0 repaired.
$runStart = [DateTime]::UtcNow
$nowL = $runStart.ToLocalTime()
$script:LogTails = @{
  'F:\Windows\Logs\CBS\CBS.log' = @((ACL $nowL.AddDays(30) 'Total Detected Corruption:	5'), (ACL $nowL.AddDays(30) 'Total Repaired Corruption:	0'))
  ($SCRATCH + '\dism.log') = @((ACL $nowL.AddMinutes(20) 'Total Detected Corruption:	0'), (ACL $nowL.AddMinutes(20) 'Total Repaired Corruption:	0'))
}
$c = Real-Read-CbsCounts 'F' $runStart $SCRATCH
$o = Get-DismOutcome 0 $false $true ([int]$c.found) ([int]$c.fixed)
T 'adv: a customer CBS.log block dated after this run (customer clock ahead) is not taken as this run''s DISM counts' ($c.found -eq 0 -and $c.fixed -eq 0 -and $o.outcome -eq 'clean') ('counts ' + $c.found + '/' + $c.fixed + ' -> outcome ' + $o.outcome + ' (the card would say "Windows found 5 damaged parts and couldn''t repair any of them" after DISM exited 0)')
$script:LogTails = @{}
