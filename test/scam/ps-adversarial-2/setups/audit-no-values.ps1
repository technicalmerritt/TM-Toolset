# accounts: auditpol ends with code 0, but none of its lines carries a
# setting value this script can read (the last column is blank). On Windows
# this is the shape of an answer the script does not understand.
$global:TmFake.Auditpol.exit = 0
$global:TmFake.Auditpol.lines = @(
  'Machine Name,Policy Target,Subcategory,Subcategory GUID,Inclusion Setting,Exclusion Setting,Setting Value'
  'DESKTOP-7Q2K,System,Logon,{0CCE9215-69AE-11D9-BED3-505054503030},Success and Failure,,'
  'DESKTOP-7Q2K,System,Other Logon/Logoff Events,{0CCE921C-69AE-11D9-BED3-505054503030},No Auditing,,'
  'DESKTOP-7Q2K,System,Process Creation,{0CCE922B-69AE-11D9-BED3-505054503030},No Auditing,,'
  'DESKTOP-7Q2K,System,Audit Policy Change,{0CCE922F-69AE-11D9-BED3-505054503030},Success,,'
  'DESKTOP-7Q2K,System,User Account Management,{0CCE9235-69AE-11D9-BED3-505054503030},Success,,'
  'DESKTOP-7Q2K,System,Security Group Management,{0CCE9237-69AE-11D9-BED3-505054503030},Success,,'
)
