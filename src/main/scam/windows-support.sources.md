# Windows support table: sources

What each entry in `windows-support.json` was checked against, and when.
Every page below was read on **20 December 2026** through Microsoft Learn.
Re-read them all, and move `checkedOn` forward, at each release.

## Pages

| Key | Page | URL |
| --- | --- | --- |
| w11-release | Windows 11 release information | https://learn.microsoft.com/en-us/windows/release-health/windows11-release-information |
| w11-lifecycle | Windows 11 Home and Pro (Lifecycle) | https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro |
| w10-release | Windows 10 release information | https://learn.microsoft.com/en-us/windows/release-health/release-information |
| w10-lifecycle | Windows 10 Home and Pro (Lifecycle) | https://learn.microsoft.com/en-us/lifecycle/products/windows-10-home-and-pro |
| w10-esu | Windows 10 Consumer Extended Security Updates (en-gb) | https://www.microsoft.com/en-gb/windows/extended-security-updates |
| esu-faq | Lifecycle FAQ - Extended Security Updates | https://learn.microsoft.com/en-us/lifecycle/faq/extended-security-updates |
| editions | Intune assignment filters: operatingSystemSKU values | https://learn.microsoft.com/en-us/intune/fundamentals/filters/ref-device-properties |
| edition-upgrade | Windows edition upgrade | https://learn.microsoft.com/en-us/windows/deployment/upgrade/windows-edition-upgrades |

## Entries

The build comes from the release information page's history heading
("Version 26H2 (OS build 26300)"). The end date comes from the release
information page's Home and Pro column where it still gives a date, and
from the lifecycle page's end time (06:59:59 Pacific on the day after)
for every version. The two agree for every entry except where noted.

| Windows | Version | Build | Last day of updates (Home, Pro) | Build from | Date from | Checked |
| --- | --- | --- | --- | --- | --- | --- |
| 11 | 26H2 | 26300 | 2028-10-10 | w11-release | w11-release (2028-10-10); w11-lifecycle says 10/10/2028 6:59:59 AM, see note 1 | 2026-12-20 |
| 11 | 26H1 | 28000 | 2028-03-14 | w11-release | w11-release; w11-lifecycle 3/15/2028 6:59:59 AM | 2026-12-20 |
| 11 | 25H2 | 26200 | 2027-10-12 | w11-release | w11-release; w11-lifecycle 10/13/2027 6:59:59 AM | 2026-12-20 |
| 11 | 24H2 | 26100 | 2026-10-13 | w11-release | w11-lifecycle 10/14/2026 6:59:59 AM (w11-release: "End of updates") | 2026-12-20 |
| 11 | 23H2 | 22631 | 2025-11-11 | w11-release | w11-lifecycle 11/12/2025 6:59:59 AM | 2026-12-20 |
| 11 | 22H2 | 22621 | 2024-10-08 | w11-release | w11-lifecycle 10/9/2024 6:59:59 AM | 2026-12-20 |
| 11 | 21H2 | 22000 | 2023-10-10 | w11-release | w11-lifecycle 10/11/2023 6:59:59 AM | 2026-12-20 |
| 10 | 22H2 | 19045 | 2025-10-14 (consumer ESU to 2027-10-12) | w10-release | w10-lifecycle 10/15/2025 6:59:59 AM; ESU from w10-esu | 2026-12-20 |
| 10 | 21H2 | 19044 | 2023-06-13 | w10-release | w10-lifecycle 6/14/2023 6:59:59 AM | 2026-12-20 |
| 10 | 21H1 | 19043 | 2022-12-13 | w10-release | w10-lifecycle 12/14/2022 6:59:59 AM | 2026-12-20 |
| 10 | 20H2 | 19042 | 2022-05-10 | w10-release | w10-lifecycle 5/11/2022 6:59:59 AM | 2026-12-20 |
| 10 | 2004 | 19041 | 2021-12-14 | w10-release | w10-lifecycle 12/15/2021 6:59:59 AM | 2026-12-20 |
| 10 | 1909 | 18363 | 2021-05-11 | w10-release | w10-lifecycle 5/12/2021 6:59:59 AM | 2026-12-20 |
| 10 | 1903 | 18362 | 2020-12-08 | w10-release | w10-lifecycle 12/9/2020 6:59:59 AM | 2026-12-20 |
| 10 | 1809 | 17763 | 2020-11-10 | w10-release | w10-lifecycle 11/11/2020 6:59:59 AM | 2026-12-20 |
| 10 | 1803 | 17134 | 2019-11-12 | w10-release | w10-lifecycle 11/13/2019 6:59:59 AM | 2026-12-20 |
| 10 | 1709 | 16299 | 2019-04-09 | w10-release | w10-lifecycle 4/10/2019 6:59:59 AM | 2026-12-20 |
| 10 | 1703 | 15063 | 2018-10-09 | w10-release | w10-lifecycle 10/10/2018 6:59:59 AM | 2026-12-20 |
| 10 | 1607 | 14393 | 2018-04-10 | w10-release | w10-lifecycle 4/11/2018 6:59:59 AM | 2026-12-20 |
| 10 | 1511 | 10586 | 2017-10-10 | w10-release | w10-lifecycle 10/11/2017 6:59:59 AM | 2026-12-20 |
| 10 | 1507 | 10240 | 2017-05-09 | w10-release | w10-lifecycle 5/10/2017 6:59:59 AM | 2026-12-20 |

No newer Windows 11 version than 26H2 was listed on 20 December 2026.

## Notes

1. **26H2 end date.** The lifecycle page shows 10/10/2028 6:59:59 AM. Every
   other row on that page ends at 06:59:59 on the day after the last Patch
   Tuesday, so this one would mean 9 October 2028, a Monday. The release
   information page gives 2028-10-10, which is the second Tuesday of October
   2028. The table uses 2028-10-10. It only matters from October 2028; check
   it again before then.
2. **Windows 10 end of support.** Windows 10 Home and Pro ended on
   14 October 2025 (w10-lifecycle: retirement 10/15/2025 6:59:59 AM;
   w10-release: "On October 14, 2025, Windows 10 reached end of support").
3. **Consumer Extended Security Updates.** w10-esu (read 20 December 2026):
   "You can enroll in ESU any time until the programme ends on 12 October,
   2027" and "Both enrollment options provide extended security updates
   through 12 October, 2027". Only Windows 10 22H2 Home, Professional, Pro
   Education or Workstations; the Microsoft account must be an administrator;
   not offered on domain-joined, Entra-joined or MDM-enrolled PCs. Ways to
   enrol: syncing PC settings (no cost), 1,000 Microsoft Rewards points, or a
   one-off purchase. w10-release lists ESU updates still being released in
   December 2026 (19045.7943).
4. **Commercial ESU (not in the table).** esu-faq: Windows 10 ESU year 1
   ends 13 October 2026, year 2 on 12 October 2027, year 3 on
   10 October 2028; "The editions that qualify for the Windows 10 ESU
   include Enterprise, Education, and Pro in Commercial use." The table holds
   the consumer date only, so from 13 October 2027 a Pro PC on paid
   commercial ESU would read "ended" when it could still be covered until
   10 October 2028. This needs a change in `judge-settings.js` (see below),
   not in the table.
5. **Enterprise, Education, IoT and LTSC.** w11-release also gives dates for
   Enterprise and Education (36 months) and for Windows 11 Enterprise LTSC
   2024 and IoT Enterprise LTSC 2024 (build 26100, mainstream end
   2029-10-09; only IoT Enterprise LTSC 2024 has extended support, to
   2034-10-10). The table covers Home and Pro only, so these editions read
   "could not tell". That is deliberate.
6. **Windows 11 SE.** w11-lifecycle lists SE under Home and Pro but says
   24H2 was the last version SE supports. CloudEdition is left out of
   `homeProEditions`, so SE reads "could not tell".
7. **Edition IDs.** The `homeProEditions` strings are the values Windows
   writes to `EditionID`. Microsoft's Intune list (editions) names Core,
   CoreN, CoreSingleLanguage, CoreCountrySpecific (Home China),
   Professional, ProfessionalN, ProfessionalSingleLanguage,
   ProfessionalEducation, ProfessionalEducationN and ProfessionalWorkstation.
   That page labels ProfessionalN as "Professional for workstation N (162)",
   which looks like a slip on the page; either way it is a Pro edition.
   ProfessionalWorkstationN is not on the page; edition-upgrade says every
   desktop edition also has an N version. Not settled by any page read: that
   the registry `EditionID` uses exactly these spellings. Bench item: read
   `EditionID` on real Home, Pro and Pro N PCs.

## Changes `judge-settings.js` would need (described, not made)

- **Commercial ESU after 12 October 2027.** In `windowsSupport()`, when the
  build is Windows 10 22H2, the edition is a Pro edition, the consumer ESU
  date has passed and the commercial year-3 date (2028-10-10) has not, return
  `unknown` with a sentence such as "Windows 10 22H2 stopped getting free
  security updates on 14 October 2025. Home PCs stopped getting Extended
  Security Updates on 12 October 2027. A PC an organisation pays for can get
  them until 10 October 2028; we could not tell whether this one does."
  This needs a second date in the table (for example `esu.commercialUntil`),
  which is a schema change, so it was not added here.
- **The 26H2 date.** Nothing to change now. Re-check note 1 before
  October 2028.
