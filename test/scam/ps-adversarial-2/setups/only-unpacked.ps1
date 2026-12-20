# accounts, scam-pc: the scam left ONE browser extension, the unpacked
# "QB Help" (C:\qb-help\ext, listed only in Chrome's Secure Preferences). The
# fixture's other new extensions (the policy-forced "Secure Bank Helper", the
# pending forced id and Edge's "Coupons") are taken out, so the judge's
# extension verdict rests on QB Help alone. The control for
# only-unpacked-bad-prefs.
Remove-FakeKeyTree 'HKLM\SOFTWARE\Policies\Google\Chrome\ExtensionInstallForcelist'
Remove-FakeKeyTree ('HKU\' + $Sid + '\SOFTWARE\Policies\Google\Chrome\ExtensionInstallForcelist')
Remove-FakeTree ($Prof + '\AppData\Local\Google\Chrome\User Data\Default\Extensions\kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk')
Remove-FakeTree ($Prof + '\AppData\Local\Microsoft\Edge\User Data\Profile 1\Extensions\pppppppppppppppppppppppppppppppp')
