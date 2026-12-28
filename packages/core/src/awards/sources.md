# Award pay guide, rules and public holiday sources

Where every number and rule the engine uses comes from. Push 2 of ticket 7 turns the figures below into typed data.

Rates and rules for Retail and Fast Food are the current (01 December 2026) version. Restaurant (MA000119) and Hospitality (MA000009) were last varied 01 July 2026, and nothing newer existed on 18 December 2026 (their next change is expected 01 July 2027). The engine must support any number of effective dates: 2026 had two rate changes (01 July and 01 December), not one. We do not backfill older rates; Eebra only ever costs forward-looking rosters.

## Sources

### General Retail Industry Award [MA000004]

- Pay guide (dollar amounts): https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000004&fileType=pdf
- Pay guide DOCX: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000004&fileType=docx
- Award text (full legal document with clauses, percentages and rules): https://awards.fairwork.gov.au/MA000004.html
- Award commenced operation: 01 January 2010 (clause 1.2)
- Pay guide published: 02 November 2026
- Award text amendments up to and including: 01 December 2026 (PR813655)
- Effective: first full pay period starting on or after 01 December 2026

### Fast Food Industry Award [MA000003]

- Pay guide: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000003&fileType=pdf
- Pay guide DOCX: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000003&fileType=docx
- Award text: https://awards.fairwork.gov.au/MA000003.html
- Award commenced operation: 01 January 2010 (clause 1.2)
- Pay guide published: 02 November 2026
- Award text amendments up to and including: 01 December 2026 (PR813654)
- Effective: first full pay period starting on or after 01 December 2026

### Restaurant Industry Award 2020 [MA000119]

- Pay guide: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000119&fileType=pdf
- Pay guide DOCX: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000119&fileType=docx
- Award text: https://awards.fairwork.gov.au/MA000119.html
- Pay guide published: 24 June 2026
- Award text amendments up to and including: 01 July 2026 (PR799280, PR799399, PR799554)
- Effective: first full pay period starting on or after 01 July 2026

### Hospitality Industry (General) Award 2020 [MA000009]

- Pay guide: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000009&fileType=pdf
- Pay guide DOCX: https://calculate.fairwork.gov.au/Download/AwardSummary?awardCode=ma000009&fileType=docx
- Award text: https://awards.fairwork.gov.au/MA000009.html
- Pay guide published: 20 November 2026 (same 01 July 2026 rates)
- Award text amendments: wages and wage related allowances PR799290, expense allowances PR799447, junior percentages PR767878 (ppc 31 Dec 2023)
- Effective: first full pay period starting on or after 01 July 2026
- Pending: AM2026/10 (vehicle allowances) names this award. It can only change the managerial motor vehicle allowance, which Eebra does not cost.

### Public holidays

- 2026: https://www.fairwork.gov.au/employment-conditions/public-holidays/2026-public-holidays
- 2027: https://www.fairwork.gov.au/employment-conditions/public-holidays/2027-public-holidays

Fair Work's list consolidates each state and territory's legislated holidays and is what employers use for award penalty rates. Each state ultimately sets its own; where Fair Work's list differs from a state's own gazette, follow the state's gazette.

### Pay guides index

https://www.fairwork.gov.au/pay-and-wages/minimum-wages/pay-guides

## Cross check verdict (16 December 2026)

Three research tasks, each run by two Claude agents reading the same source independently, outputs then compared cell by cell:

- Pay guides: every dollar amount matched between the two agents.
- Award texts: every percentage, clause reference, trigger rule, break rule and allowance matched between the two agents.
- Public holidays: every date, day of week, part-day window and region restriction matched across all 8 jurisdictions for both 2026 and 2027.

Raw agent outputs in the session scratchpad: `payguides\extract-a.md` and `extract-b.md`, `awards\extract-a.md` and `extract-b.md`, `holidays\extract-a.md` and `extract-b.md`.

---

## MA000004 General Retail Industry Award

### Classifications (clause 14, Schedule A)

Eight Retail Employee levels, defined in Schedule A by skill and responsibility. The "standard" rate (used for percentage-based allowances) is the Level 4 minimum hourly rate ($29.45).

| Level | Short description |
|---|---|
| 1 | Retail employee level 1: basic retail functions (serving, stock, delivery, cleaning, Clerical Assistant Level 1). Shop assistant, check-out operator, trolley collector, demonstrator. |
| 2 | Higher than Level 1. Forklift operator, ride-on equipment operator. |
| 3 | Higher than Level 2. Supervisory assistance, opening/closing, senior salesperson, non-qualified cook. |
| 4 | Trades-qualified or Cert III, managing a department, supervising up to 4, buying/ordering with discretion, Clerical Officer Level 2. |
| 5 | Tradesperson in charge of other tradespersons, service supervisor of more than 15. |
| 6 | Department manager with 5+ employees, duty manager, Clerical Officer Level 3. |
| 7 | Visual merchandiser (Diploma), Clerical Officer Level 4. |
| 8 | Shop manager with departments, Clerical Officer Level 5. |

### Adult full-time and part-time rates (effective 01 Dec 2026)

| Level | Weekly rate | Hourly rate |
|---|---|---|
| 1 | $1,056.80 | $27.81 |
| 2 | $1,081.00 | $28.45 |
| 3 | $1,097.80 | $28.89 |
| 4 | $1,119.10 | $29.45 |
| 5 | $1,165.10 | $30.66 |
| 6 | $1,182.10 | $31.11 |
| 7 | $1,241.40 | $32.67 |
| 8 | $1,291.80 | $33.99 |

### Adult casual rates

| Level | Casual hourly rate |
|---|---|
| 1 | $34.76 |
| 2 | $35.56 |
| 3 | $36.11 |
| 4 | $36.81 |
| 5 | $38.33 |
| 6 | $38.89 |
| 7 | $40.84 |
| 8 | $42.49 |

### Casual loading

**25%** (clause 11.1), on top of the minimum hourly rate.

### Junior percentages (clause 17.2, Table 5; Retail Employee Levels 1-3 only)

From 01 Dec 2026 to 30 Jun 2027:

| Age / tenure | Percentage of adult rate |
|---|---|
| Under 16 | 45% |
| 16 | 50% |
| 17 | 60% |
| 18, 6 months or less | 70% |
| 18, more than 6 months | 75% |
| 19, 6 months or less | 80% |
| 19, more than 6 months | 85% |
| 20, 6 months or less | 90% |
| 20, more than 6 months | 100% |

Juniors at Level 4 and above get the full adult rate (clause 17.2b). Percentages for 18+ and 19+ with more than 6 months service phase up each 01 Jul and 01 Dec through to 01 Jul 2029 (to 100%). The engine stores the full schedule with effective dates.

### Junior rates, full-time and part-time (dollar amounts for the 01 Dec 2026 bracket)

| Age bracket | Level 1 wk / hr | Level 2 wk / hr | Level 3 wk / hr |
|---|---|---|---|
| Under 16 | $475.56 / $12.51 | $486.45 / $12.80 | $494.01 / $13.00 |
| 16 | $528.40 / $13.91 | $540.50 / $14.22 | $548.90 / $14.44 |
| 17 | $634.08 / $16.69 | $648.60 / $17.07 | $658.68 / $17.33 |
| 18, 6 months or less | $739.76 / $19.47 | $756.70 / $19.91 | $768.46 / $20.22 |
| 18, more than 6 months | $792.60 / $20.86 | $810.75 / $21.34 | $823.35 / $21.67 |
| 19, 6 months or less | $845.44 / $22.25 | $864.80 / $22.76 | $878.24 / $23.11 |
| 19, more than 6 months | $898.28 / $23.64 | $918.85 / $24.18 | $933.13 / $24.56 |
| 20, 6 months or less | $951.12 / $25.03 | $972.90 / $25.60 | $988.02 / $26.00 |
| 20, more than 6 months | $1,056.80 / $27.81 | $1,081.00 / $28.45 | $1,097.80 / $28.89 |

### Junior rates, casual (dollar amounts for the 01 Dec 2026 bracket)

| Age bracket | Level 1 hr | Level 2 hr | Level 3 hr |
|---|---|---|---|
| Under 16 | $15.64 | $16.00 | $16.25 |
| 16 | $17.39 | $17.78 | $18.05 |
| 17 | $20.86 | $21.34 | $21.66 |
| 18, 6 months or less | $24.34 | $24.89 | $25.28 |
| 18, more than 6 months | $26.08 | $26.68 | $27.09 |
| 19, 6 months or less | $27.81 | $28.45 | $28.89 |
| 19, more than 6 months | $29.55 | $30.23 | $30.70 |
| 20, 6 months or less | $31.29 | $32.00 | $32.50 |
| 20, more than 6 months | $34.76 | $35.56 | $36.11 |

### Apprentice rates (hourly, 01 Dec 2026)

Apprentices who started before 01 January 2014 are not in this table; the guide refers them to the Fair Work Pay and Conditions Tool.

| Apprenticeship | Year 1 | Year 2 | Year 3 | Year 4 |
|---|---|---|---|---|
| 4 year, started after 01 Jan 2014, did not complete Year 12 | $14.73 | $17.67 | $23.56 | $26.51 |
| 4 year, started after 01 Jan 2014, completed Year 12 | $16.20 | $19.14 | $23.56 | $26.51 |
| 3 year, started after 01 Jan 2014, did not complete Year 12 | $14.73 | $17.67 | $23.56 | — |
| 3 year, started after 01 Jan 2014, completed Year 12 | $16.20 | $19.14 | $23.56 | — |
| Adult apprentice, 4 year, started after 01 Jan 2014 | $23.56 | $27.81 | $27.81 | $27.81 |
| Adult apprentice, 3 year, started after 01 Jan 2014 | $23.56 | $27.81 | $27.81 | — |

### Ordinary hours of work (clause 15)

- Full-time: average 38 ordinary hours per week.
- Rostering: 38 in 1 week; 76 in 2; 114 in 3; 152 in 4; or an average of 38 over a longer agreed period (clause 15.6).
- **Max 9 ordinary hours on any day**; up to 11 ordinary hours allowed on **one day per week** (clauses 15.4, 15.5).
- Max 5 days per week (or 6 one week in a 2-week cycle, if the other week has 4 or fewer days).
- 2 consecutive days off per week (or 3 per fortnight).
- Max 6 consecutive days worked.
- Roster period ≤ 4 weeks (except agreed longer period under clause 15.6(g)(v)).

### Span of ordinary hours (Table 2, clause 15.1)

- Monday to Friday: **7:00 am to 9:00 pm**
- Saturday: **7:00 am to 6:00 pm**
- Sunday: **9:00 am to 6:00 pm**

Exceptions (clause 15.2): from 5am in a newsagency; until midnight in a video shop; until 11pm on all days if the retailer's trading hours extend beyond 9pm Mon-Fri or 6pm Sat/Sun.

### Overtime (clause 21)

Triggers (Table 10):
- **Full-time**: in excess of ordinary hours; or outside the span of ordinary hours (unless shiftwork); or outside roster conditions in clause 15.
- **Part-time**: in excess of guaranteed hours (as agreed/varied under clauses 10.5, 10.6, 10.11); or outside the span.
- **Casual**: in excess of 38 ordinary hours per week (averaged over roster cycle where there is one); or outside the span; or in excess of 11 hours on one day of the week or 9 hours on any other day.
- Calculated daily (clause 21.2b).

Rates (Table 11, clause 21.2c):

| For overtime worked on | Full-time and part-time | Casual (includes casual loading) |
|---|---|---|
| Monday to Saturday, first 3 hours | **150%** | **175%** |
| Monday to Saturday, after 3 hours | **200%** | **225%** |
| Sunday | **200%** | **225%** |
| Public holiday | **250%** | **275%** |

Time off instead of pay by written agreement, taken within 6 months (clause 21.3).

### Penalty rates on ordinary hours (clause 22.1, Table 12)

| Time worked | Full-time and part-time | Casual |
|---|---|---|
| Monday to Friday after 6pm | **125%** | **150%** |
| Saturday (all ordinary hours) | **125%** | **150%** |
| Sunday (all ordinary hours) | **150%** | **175%** |
| Public holiday (all ordinary hours) | **225%** | **250%** |

### Minimum engagement

| Employment type | Minimum per shift | Clause |
|---|---|---|
| Full-time | No daily minimum (avg 38/week) | 9 |
| Part-time | 3 consecutive hours | 10.9 |
| Casual (standard) | 3 hours | 11.2 |
| Casual, full-time secondary school student | 1.5 hours, if engaged 3:00pm-6:30pm on a school day, with parent approval, and a longer shift isn't possible | 11.3 |
| Junior | No separate minimum; applies the above by employment type | — |

### Paid rest breaks (clause 16.2, Table 3)

| Hours per shift | Paid rest breaks |
|---|---|
| Less than 4 | None |
| 4 to 5 | One 10-minute paid break |
| 5 to 7 | One 10-minute paid break |
| 7 to 10 | Two 10-minute paid breaks (one per half of shift) |
| 10 or more | Two 10-minute paid breaks |

For shiftworkers, all rest and meal breaks are **paid** and form part of hours worked (clause 26).

### Unpaid meal breaks (clause 16.2, Table 3)

| Hours per shift | Unpaid meal breaks |
|---|---|
| Less than 5 | None |
| 5 to 7 | One 30-60 minute break |
| 7 to 10 | One 30-60 minute break |
| 10 or more | Two 30-60 minute breaks |

Rules (clause 16.5): no break in the first or last hour of work; rest and meal breaks cannot be combined; cannot require more than 5 hours of work without a meal break.

**No late or missed meal break penalty stated in this award.**

### Rest between shifts (clause 16.6)

- **12 hours minimum** between finishing one day and starting the next.
- If started without the 12-hour break, pay **200%** of minimum hourly rate until the 12-hour break is taken.
- No loss of pay for ordinary hours missed during the required break.
- By agreement, the minimum may be reduced to **10 hours**.

### Public holidays (clause 33)

- Pay at Table 12 penalty rate: **225% FT/PT, 250% casual**.
- Substitution by agreement; if the employee works both the public holiday and the substituted day, the PH penalty rate applies to only one — employee chooses.
- Alternative for FT/PT (clause 22.2): by agreement, paid at ordinary rate on the PH plus equivalent paid time added to annual leave or taken within 28 days.

### Shiftwork (Part 6, clauses 23-27)

Only applies to employees specifically employed as shiftworkers.

What counts as a shift (clause 24):
- Non-baking: a shift starting at or after 6pm on one day and before 5am on the following day (clause 24.1). The start time decides it, not the finish.
- Baking production: a shift starting at or after midnight and before 6am.

Shiftwork rates (clause 25.1):

| When | Full-time and part-time | Casual |
|---|---|---|
| Midnight Sunday to midnight Friday | **130%** | **155%** |
| Saturday | **150%** | **175%** |
| Sunday | **175%** | **200%** |
| Public holiday (whole shift) | **225%** | **250%** |

Baking production (clause 25.2):

| When | Full-time and part-time | Casual |
|---|---|---|
| Early morning (start ≥ 2am, < 6am) | 112.5% | 137.5% |
| Night (start ≥ midnight, < 2am) | 130% | 155% |

These apply instead of other shiftwork rates and overtime for all hours up to 38/week and 9/day.

### Allowances (clause 19; dollar amounts current at 01 Dec 2026)

**Event-based (paid when a specific event happens):**

| Allowance | Amount | Clause |
|---|---|---|
| Overtime meal | $24.56 (plus $22.27 if overtime > 4 hours) | 19.2 |
| Cold work, 0°C and above | $0.38 per hour | 19.9(b) |
| Cold work, below 0°C | Additional $0.59 per hour ($0.97 total) | 19.9(c) |
| Motor vehicle | $1.00 per km | 19.7 |
| Recall | Minimum 3 hours at the appropriate rate | 19.11 |
| Transport (late night) | Cost of commercial passenger vehicle; start < 7am or finish > 10pm, no alternative | 19.8 |
| Working away, travel time | Ordinary rate (150% Sun/PH) for excess travel | 19.5 |
| Working away, excess fares | Reimbursement for up to 3 weeks | 19.4 |
| Moving expenses | Total cost including fares on transfer | 19.6 |

**Person-based (paid based on who the employee is / where they work):**

| Allowance | Amount | Clause |
|---|---|---|
| First aid | $14.55 per week | 19.10 |
| Liquor licence | $34.69 per week | 19.12 |
| Laundry, full-time | $6.42 per week | 19.3(c) |
| Laundry, part-time or casual | $1.28 per shift | 19.3(c) |
| District: Broken Hill (County of Yancowinna, NSW) | $1.26 per hour | 19.13 |
| Higher duties (> 2 hours in a day/shift) | Higher classification rate for the whole day/shift | 17.5 |
| Higher duties (≤ 2 hours) | Higher classification rate for the time performed | 17.5 |

### Other rules affecting wage calculation

- **Split shifts / broken shifts**: not stated. Ordinary hours must be continuous except for breaks (clause 15.3).
- **Annual leave loading** (clause 28.3): greater of 17.5% of the minimum hourly rate for ordinary hours or the ordinary rate inclusive of penalty/shift rates under clauses 22/25.
- **Time off instead of overtime pay** (clause 21.3): by written agreement, time off equivalent to the overtime payment; taken within 6 months.
- **Adult rate** applies from age 21 (clause 2).

---

## MA000003 Fast Food Industry Award

### Classifications (clause 12.4)

Three levels. Level 3 is split in the rate table by how many people the employee is in charge of.

| Level | Short description |
|---|---|
| 1 | Preparation, orders, cooking, sale, serving, delivery of takeaway meals/snacks/beverages or in food courts. Incidental cleaning including toilets. |
| 2 | Day-to-day supervision of Level 1 employees and/or training new employees, or using trade skills. |
| 3 | Appointed by the employer to be in charge of a shop, food outlet or delivery outlet. |

The "standard" rate (used for percentage-based allowances) is the Level 2 minimum hourly rate ($29.45).

### Adult full-time and part-time rates (effective 01 Dec 2026)

| Level | Name | Weekly rate | Hourly rate |
|---|---|---|---|
| 1 | Level 1 | $1,056.80 | $27.81 |
| 2 | Level 2 | $1,119.10 | $29.45 |
| 3 | Level 3, in charge of 1 or no persons | $1,136.40 | $29.91 |
| 3 | Level 3, in charge of 2 or more persons | $1,150.40 | $30.27 |

### Adult casual rates

| Level | Casual hourly rate |
|---|---|
| 1 | $34.76 |
| 2 | $36.81 |
| 3 (1 or no persons) | $37.39 |
| 3 (2 or more persons) | $37.84 |

### Casual loading

**25%** (clause 11.2b), on top of the minimum hourly rate for each ordinary hour worked.

### Junior percentages (clause 15.2, Table 4)

From 01 Dec 2026 to 30 Jun 2027:

| Age / tenure | Percentage of adult rate |
|---|---|
| Under 16 | 40% |
| 16 | 50% |
| 17 | 60% |
| 18, 6 months or less | 70% |
| 18, more than 6 months | 75% |
| 19, 6 months or less | 80% |
| 19, more than 6 months | 85% |
| 20, 6 months or less | 90% |
| 20, more than 6 months | 95% |

Percentages for 18+/19+/20+ with more than 6 months tenure phase up each 01 Jul and 01 Dec through to 01 Jul 2029. Corrected 16 Dec 2026 from the award PDF (Table 4, PR813654): Fast Food 20-year-olds with more than 6 months service are 95% until 30 Jun 2027, then 100% from 01 Jul 2027. An earlier note here said they "only reach 95%", which was wrong. Store this phase schedule as data.

Full phase schedule (Table 4), both awards share the 18 to 20 rows:

| Age / service | 01 Dec 26 | 01 Jul 27 | 01 Dec 27 | 01 Jul 28 | 01 Dec 28 | 01 Jul 29 |
|---|---|---|---|---|---|---|
| 18, more than 6 months | 75 | 80 | 85 | 90 | 95 | 100 |
| 19, more than 6 months | 85 | 90 | 95 | 100 | 100 | 100 |
| 20, more than 6 months (Fast Food) | 95 | 100 | 100 | 100 | 100 | 100 |
| 20, more than 6 months (Retail) | 100 | 100 | 100 | 100 | 100 | 100 |

Other rows do not change across the phases. Note 2 of both tables: each percentage takes effect from the employee's first full pay period starting on or after the date.

### Junior rates, full-time and part-time (dollar amounts for the 01 Dec 2026 bracket)

| Age bracket | L1 wk/hr | L2 wk/hr | L3 (1 or no) wk/hr | L3 (2+) wk/hr |
|---|---|---|---|---|
| Under 16 | $422.72 / $11.12 | $447.64 / $11.78 | $454.56 / $11.96 | $460.16 / $12.11 |
| 16 | $528.40 / $13.91 | $559.55 / $14.73 | $568.20 / $14.95 | $575.20 / $15.14 |
| 17 | $634.08 / $16.69 | $671.46 / $17.67 | $681.84 / $17.94 | $690.24 / $18.16 |
| 18, 6 months or less | $739.76 / $19.47 | $783.37 / $20.62 | $795.48 / $20.93 | $805.28 / $21.19 |
| 18, more than 6 months | $792.60 / $20.86 | $839.33 / $22.09 | $852.30 / $22.43 | $862.80 / $22.71 |
| 19, 6 months or less | $845.44 / $22.25 | $895.28 / $23.56 | $909.12 / $23.92 | $920.32 / $24.22 |
| 19, more than 6 months | $898.28 / $23.64 | $951.24 / $25.03 | $965.94 / $25.42 | $977.84 / $25.73 |
| 20, 6 months or less | $951.12 / $25.03 | $1,007.19 / $26.51 | $1,022.76 / $26.91 | $1,035.36 / $27.25 |
| 20, more than 6 months | $1,003.96 / $26.42 | $1,063.15 / $27.98 | $1,079.58 / $28.41 | $1,092.88 / $28.76 |

### Junior rates, casual (dollar amounts for the 01 Dec 2026 bracket)

| Age bracket | L1 hr | L2 hr | L3 (1 or no) hr | L3 (2+) hr |
|---|---|---|---|---|
| Under 16 | $13.90 | $14.73 | $14.95 | $15.14 |
| 16 | $17.39 | $18.41 | $18.69 | $18.93 |
| 17 | $20.86 | $22.09 | $22.43 | $22.70 |
| 18, 6 months or less | $24.34 | $25.78 | $26.16 | $26.49 |
| 18, more than 6 months | $26.08 | $27.61 | $28.04 | $28.39 |
| 19, 6 months or less | $27.81 | $29.45 | $29.90 | $30.28 |
| 19, more than 6 months | $29.55 | $31.29 | $31.78 | $32.16 |
| 20, 6 months or less | $31.29 | $33.14 | $33.64 | $34.06 |
| 20, more than 6 months | $33.03 | $34.98 | $35.51 | $35.95 |

### Ordinary hours of work (clause 13)

- Full-time: average 38 ordinary hours per week over no more than 4 weeks.
- Rostering: 38/1 week, 76/2, 114/3, 152/4 (clause 13.2).
- **Max 11 ordinary hours on any day** (clause 13.5) — larger than Retail's 9.
- **No span of ordinary hours table** — Table 6 penalty rates handle times of day.

### Overtime (clause 20, Table 5)

Triggers:
- **Full-time** (20.2): in excess of 38 ord/week or 4-week avg; or in excess of 5 days/week (or 6 one week if the next week has ≤ 4 days); or in excess of 11 ord/day; or before rostered start; or after rostered finish; or outside ord hours.
- **Part-time** (20.3): same as full-time plus in excess of agreed hours (clauses 10.3, 10.5, 10.7).
- **Casual** (20.4): in excess of 38 ord/week (or roster-cycle average); or in excess of 11 ord on any one day.
- **Minimum Sunday overtime payment**: if Sunday overtime is not immediately before or after ordinary hours, pay the overtime rate for a minimum of 4 hours (clause 20.5).
- Each Mon-Sat day stands alone (clause 20.6b).

Rates (Table 5, clause 20.6a):

| For overtime worked | Full-time and part-time | Casual (includes casual loading) |
|---|---|---|
| Monday to Saturday, first 2 hours | **150%** | **175%** |
| Monday to Saturday, after 2 hours | **200%** | **225%** |
| Sunday (all overtime hours) | **200%** | **225%** |
| Public holiday (all overtime hours) | **250%** | **275%** |

Time off instead of pay by written agreement, taken within 6 months (clause 20.7).

### Penalty rates on ordinary hours (clause 21, Table 6)

| Time worked | Full-time and part-time | Casual |
|---|---|---|
| Monday to Friday, 10pm to midnight | **110%** | **135%** |
| Monday to Friday, midnight to 6am | **115%** | **140%** |
| Saturday (any time) | **125%** | **150%** |
| Sunday, Level 1 (any time) | **125%** | **150%** |
| Sunday, Level 2 and 3 (any time) | **150%** | **175%** |
| Public holiday (any time) | **225%** | **250%** |

**Note the Level 1 Sunday oddity**: Level 1 pays the same rate on Sunday as Saturday (no Sunday premium). Levels 2 and 3 get the Sunday premium. The engine must look up Sunday rate by level, not treat all levels the same.

### Minimum engagement

| Employment type | Minimum per shift | Clause |
|---|---|---|
| Full-time | No daily minimum (avg 38/week) | 9 |
| Part-time | 3 consecutive hours | 10.2, 10.3(e) |
| Casual | 3 consecutive hours | 11.3 |
| Junior / school student | No separate minimum stated | — |

### Paid rest breaks (clause 14.1, Table 2)

| Hours per shift | Paid rest breaks |
|---|---|
| Less than 4 | None |
| 4 to 5 | One 10-minute paid break |
| 5 to 9 | One 10-minute paid break |
| 9 or more, with 2 unpaid meal breaks taken | One 10-minute paid break |
| 9 or more, with 1 unpaid meal break taken | Two 10-minute paid breaks (one per half of shift) |

Rest breaks count as time worked.

### Unpaid meal breaks (clause 14.1, Table 2)

| Hours per shift | Unpaid meal breaks |
|---|---|
| Less than 5 | None |
| 5 to 9 | One 30-60 minute break |
| 9 or more (default, 1 break) | One 30-60 minute break |
| 9 or more (if 2 unpaid taken) | Two 30-60 minute breaks |

Rules (clause 14.5): no break in the first or last hour of work; rest and meal breaks cannot be combined; cannot require more than 5 hours of work without a meal break.

**No late or missed meal break penalty stated in this award.**

### Rest between shifts

**Not stated in this award.** Unlike Retail, Fast Food does not prescribe a minimum break between shifts. The engine warns on short gaps but does not add a penalty.

### Shiftwork

**Not stated in this award** (no shiftwork Part). Night and weekend work is handled by Table 6 penalty rates on ordinary hours.

### Public holidays (clause 27)

- Pay at Table 6 penalty rate: **225% FT/PT, 250% casual**.
- Substitution by agreement (whole day or part-day). If employee works both the holiday and the substituted day, the PH penalty rate applies to only one — employee chooses.
- Overtime on a public holiday: 250% FT/PT, 275% casual (Table 5).

### Allowances (clause 17; dollar amounts current at 01 Dec 2026)

**Event-based:**

| Allowance | Amount | Clause |
|---|---|---|
| Overtime meal | $17.33 (plus $15.66 if overtime > 4 hours) | 17.4 |
| Cold work | $0.38 per hour | 17.3(a) |
| Cold work, below 0°C | Additional $0.59 per hour ($0.97 total) | 17.3(b) |
| Motor vehicle, delivery driver (primary engagement) | $0.53 per km | 17.8 |
| Motor vehicle, other | $1.00 per km | 17.8 |
| Transport (late night) | Cost of commercial passenger vehicle; finish > 10pm or start < 7am, no alternative | 17.7 |
| Working away, travel time | Ordinary rate (150% Sun/PH) for excess travel | 17.6 |
| Working away, excess fares | Reimbursement | 17.6 |
| Excess travel (transfer up to 3 weeks) | Reimbursement | 17.9 |
| Moving expenses | Total cost on transfer | 17.10 |

**Person-based:**

| Allowance | Amount | Clause |
|---|---|---|
| Laundry, full-time | $6.42 per week | 17.5(b) |
| Laundry, part-time or casual | $1.28 per shift | 17.5(b) |
| District: Broken Hill (County of Yancowinna, NSW) | $47.90 per week | 17.2 |

**No first aid, liquor licence, recall, or higher duties allowance in this award.**

### Other rules affecting wage calculation

- **Split shifts / broken shifts**: not stated. Ordinary hours must be continuous except for breaks (clause 13.6).
- **Accident pay** (clause 18): weekly top-up to the normal wage while on workers' compensation, for up to 26 weeks, with exclusions.
- **Annual leave loading** (clause 22.2): greater of 17.5% or weekend penalty amounts for ordinary hours on a weekend.
- **National training wage** (clause 15.4): incorporates Schedule E of the Miscellaneous Award 2020 for trainees. No apprentice provisions in this award.
- **Time off instead of overtime pay** (clause 20.7): same as Retail.
- **Adult rate** applies from age 21 (clause 2).

---

## MA000119 Restaurant Industry Award

Researched 18 December 2026 (push 3B). Two agents extracted the pay guide and two the award text, independently; every figure and clause matched. Raw outputs outside the repo in `eebra-research\push3b\out\` (`ma000119-payguide-A.md`, `-B.md`, `ma000119-award-A.md`, `-B.md`). Rules settled by research agents are in "Push 3B research answers" near the end of this file.

### Coverage (clause 4)

- Restaurants, reception centres, night clubs, cafés and roadhouses, including catering by a restaurant business (4.2).
- Not a restaurant operated in, or in connection with, a hotel, motel, hostel, boarding establishment or club (4.2, 4.4(d)). Those take the venue's award (Hospitality or Clubs), **even when the restaurant is leased to a separate company** (FWO K600004, K600225).
- Also excluded: contract caterers, retail, fast food, in flight and aged care catering, hospitals, boarding schools.
- Where more than one award could apply, the most appropriate classification decides (4.5).
- Coverage by business type (two agents, 40 types, `coverage-reconciled.md`): table service café, restaurant, standalone nightclub and function centre are Restaurant. A counter café depends on eat in versus takeaway, so the owner picks (mostly eat in: Restaurant; mostly takeaway: Fast Food).

### Classifications (clause 14, Schedule A)

Seven levels, several streams per level. The "standard rate" is the Level 4 rate ($1,119.10 weekly, $29.45 hourly), used for apprentice rates and the flat and split shift amounts.

| Level | Grades | Short description |
|---|---|---|
| Introductory | none | New to the industry, not yet at Level 1 competency. Up to 3 months, plus up to 3 more by agreement (A.1). |
| 1 | F&B attendant grade 1; Kitchen attendant grade 1 | Glass collecting, clearing and setting tables, cleaning, receiving money; kitchen cleaning and pantry. |
| 2 | F&B attendant grade 2; Cook grade 1; Kitchen attendant grade 2; Clerical grade 1; Storeperson grade 1; Door person/security officer grade 1 | Liquor service, general waiting, snack bar, reservations; breakfasts and snacks. |
| 3 | F&B attendant grade 3; Cook grade 2; Kitchen attendant grade 3; Clerical grade 2; Storeperson grade 2; Timekeeper/security officer grade 2; Handyperson | Trained waiting and liquor service, helps supervise; trained cook. |
| 4 | F&B attendant grade 4 (tradesperson); Cook grade 3 (tradesperson); Clerical grade 3; Storeperson grade 3 | Fine dining skilled service; commis chef. |
| 5 | F&B supervisor; Cook grade 4 (tradesperson); Clerical supervisor | Supervises F&B staff; demi chef. |
| 6 | Cook grade 5 (tradesperson) | Chef de partie. |

- AQF Certificate III or higher in the work means at least Level 4 (clause 2 note 1). F&B grade 3 needs Certificate II (note 2).
- **Schedule AA (alternative levels) and Schedule R (170% exemption rate) expired 10 August 2022.** They are still printed. Never offer them.

### Adult full-time and part-time rates (effective ppc 01 Jul 2026, Table 3)

| Level | Weekly rate | Hourly rate |
|---|---|---|
| Introductory | $978.10 | $25.74 |
| 1 | $1,004.90 | $26.44 |
| 2 | $1,029.10 | $27.08 |
| 3 | $1,062.90 | $27.97 |
| 4 | $1,119.10 | $29.45 |
| 5 | $1,189.40 | $31.30 |
| 6 | $1,221.10 | $32.13 |

Every hourly rate is the weekly rate / 38, rounded to the cent.

### Adult casual rates

| Level | Casual hourly rate |
|---|---|
| Introductory | $32.18 |
| 1 | $33.05 |
| 2 | $33.85 |
| 3 | $34.96 |
| 4 | $36.81 |
| 5 | $39.13 |
| 6 | $40.16 |

### Casual loading

**25%** of the minimum hourly rate for each hour worked (11.1). Built into the casual penalty columns, never added to overtime (see Overtime).

### Junior percentages (clause 18.2, Table 4, ppc 31 Dec 2023)

| Age | Percentage of adult rate |
|---|---|
| Under 17 | 50% |
| 17 | 60% |
| 18 | 70% |
| 19 | 85% |
| 20 | 100% |

- No under 16 band, no 6 month service split, no phase in.
- **Applies at every level** (18.2(a) has no level limit; the pay guide prints junior rates for every level, Level 6 included).
- **Adult rate instead** for a junior liquor service employee (13.5): anyone who sells, serves or delivers alcohol, waiters bringing drinks to tables included ([2018] FWCFB 7263 [160] to [165]). Also for a trade qualified junior (completed apprenticeship), adult rate of their own level (pay guide note; the award sets only a floor of the standard rate, 18.3(a)(i)).
- **Rounding:** the junior weekly rate is rounded to the nearest $0.10 (18.2(b), (c)), and the pay guide's junior hourly = round(adult weekly x % / 38). All 96 junior FT/PT cells match that path; 11 differ by a cent from adult hourly x %. Junior casual = round(junior hourly x 125%). Confirm whether the $0.10 weekly rounding goes before the / 38 when building the data (no printed cell tells them apart so far).
- Under 18s must not be required to work more than 10 hours in a shift (13.3).

### Junior rates, full-time and part-time (hourly, ppc 01 Jul 2026)

| Level | Under 17 | 17 | 18 | 19 |
|---|---|---|---|---|
| Introductory | $12.87 | $15.44 | $18.02 | $21.88 |
| 1 | $13.22 | $15.87 | $18.51 | $22.48 |
| 2 | $13.54 | $16.25 | $18.96 | $23.02 |
| 3 | $13.99 | $16.78 | $19.58 | $23.78 |
| 4 | $14.73 | $17.67 | $20.62 | $25.03 |
| 5 | $15.65 | $18.78 | $21.91 | $26.61 |
| 6 | $16.07 | $19.28 | $22.49 | $27.31 |

Age 20 is paid the adult rate (100%); the guide prints no table for it.

### Junior rates, casual (hourly, ppc 01 Jul 2026)

| Level | Under 17 | 17 | 18 | 19 |
|---|---|---|---|---|
| Introductory | $16.09 | $19.30 | $22.53 | $27.35 |
| 1 | $16.53 | $19.84 | $23.14 | $28.10 |
| 2 | $16.93 | $20.31 | $23.70 | $28.78 |
| 3 | $17.49 | $20.98 | $24.48 | $29.73 |
| 4 | $18.41 | $22.09 | $25.78 | $31.29 |
| 5 | $19.56 | $23.48 | $27.39 | $33.26 |
| 6 | $20.09 | $24.10 | $28.11 | $34.14 |

### Apprentice rates (cooking trade only, clauses 18.3 to 18.5)

Percent of the standard weekly rate, / 38 for the hourly rate. Competency stages (apprenticed after 23 Jan 2020) use the same percentages (18.3(b), Table 6).

| Year or stage | % | Weekly | Hourly | Adult apprentice (started on or after 1 Jan 2014) weekly / hourly |
|---|---|---|---|---|
| 1 | 55 | $615.51 | $16.20 | $895.28 / $23.56 (80% of standard) |
| 2 | 65 | $727.42 | $19.14 | $978.10 / $25.74 (lowest Table 3 rate) |
| 3 | 80 | $895.28 | $23.56 | $978.10 / $25.74 |
| 4 | 95 | $1,063.15 | $27.98 | $1,063.15 / $27.98 |

- 4th year proficiency (18.4): standard rate ($29.45) after 9 months (attained once), after 6 months (twice), or all year (three times). The pay guide sends proficiency cases to the Pay and Conditions Tool.
- Adult apprentice who worked for the employer at least 6 months full time or 12 months part time or regular casual keeps their old classification rate (18.5(c), (d)).
- Under 18 apprentices cannot be required to work overtime (12.5). No casual apprentice table. No Year 12 split (unlike Retail).

### Ordinary hours of work (clauses 9, 10, 11, 15)

- Full time: average 38 a week over no more than 4 weeks (9). At least 6 and at most 11.5 ordinary hours on any day, excluding meal breaks (15.1(a), (b)).
- Part time: at least 8 and under 38 a week (or that average over the roster cycle) (10.2). Rostered between 3 and 11.5 hours a day, never outside their written availability, 2 days off a week (10.7).
- Casual: at most 12 hours a day or shift and 38 a week, averaged over a roster cycle of at most 4 weeks (11.2).
- More than 10 ordinary hours on more than 3 days in a row needs a 48 hour break after (15.1(c)); at most 8 such days in 4 weeks (15.1(d)); at least 8 full days off in 4 weeks (15.1(f)).
- Rosters show name, start and finish; changes by agreement or 7 days' notice (15.3).
- No maximum days a week and no maximum days in a row beyond the above.

### Span of ordinary hours

**None.** Ordinary hours can fall at any time on any day; the time only changes the penalty. "Spread of hours" (15.1(g)) is only the 12 hour limit on a split shift ([2018] FWCFB 2559 [14]). So a 9am to 7pm day is not overtime.

### Overtime (clauses 10.13, 11.5, 23)

Triggers:
- **Full time** (23.1(a)): work outside the rostered hours, past 11.5 ordinary hours a day, past the 38 hour average over the agreed cycle (up to 4 weeks), or past a 12 hour split shift spread.
- **Part time** (10.13(b)): past 38 a week (averaged over the roster cycle), past 11.5 a day, or past **the rostered hours**. Hours rostered beyond the guaranteed hours with the required notice are ordinary time. **No written agreement test** (unlike Retail 10.6).
- **Casual** (11.5): past 12 hours a day or shift, or past 38 a week (averaged over a roster cycle of up to 4 weeks).
- **Any employee, rostered day off** (23.1(d), (e)): 200%, paid at least 4 hours (not if it continues a roster that started the day before).
- **Any employee, break after overtime** (23.2): if the next rostered start is less than 8 hours after overtime ended and no 8 hour break is had, the whole next shift is at overtime rates until an 8 hour break (the employee may start late without losing pay instead, 23.2(b)).
- Overtime on each day stands alone (23.3): the first 2 hours tier restarts each day.

Rates (Table 7, % of the minimum hourly rate):

| Overtime worked on | Full time and part time | Casual (no casual loading) |
|---|---|---|
| Monday to Friday, first 2 hours | **150%** | **150%** |
| Monday to Friday, after 2 hours | **200%** | **200%** |
| Saturday, first 2 hours | **175%** | **175%** |
| Saturday, after 2 hours | **200%** | **200%** |
| Sunday | **200%** | **200%** |
| Rostered day off | **200%** | none printed |
| Public holiday | **225%** | **250%** |

The public holiday row is not printed in Table 7 (its note points to 24.1); 225% / 250% is the settled reading (see research answers). Casual overtime figures in Schedule B.1.4 and the pay guide equal the full time figures.

Time off instead of overtime (23.5): by written agreement, time off equal to the overtime payment (2 hours at 150% gives 3 hours off), taken within 6 months.

### Penalty rates on ordinary hours (clause 24.2, Table 8)

| Time worked | Full time and part time | Casual, Introductory to Level 2 | Casual, Level 3 to 6 |
|---|---|---|---|
| Monday to Friday, 6am to 10pm | 100% | 125% | 125% |
| Monday to Friday, 10pm to midnight | 100% plus $2.95 | 125% plus $2.95 | 125% plus $2.95 |
| Monday to Friday, midnight to 6am | 100% plus $4.42 | 125% plus $4.42 | 125% plus $4.42 |
| Saturday | **125%** | **150%** | **150%** |
| Sunday | **150%** | **150%** | **175%** |
| Public holiday | **225%** | **250%** | **250%** |

- Casual columns include the casual loading. **A casual's Sunday rate depends on their level**: 150% at Introductory to Level 2, 175% at Level 3 to 6.
- No weekday evening percentage (Retail's 6pm rule does not exist here).
- **Not cumulative** (24.3(a)): where more than one penalty applies, pay only the higher one. The missed meal break penalty is paid on top (24.3(b)).

### Flat late night and early morning amounts (24.2, Schedule C.3)

- **$2.95** (10% of the standard hourly rate) Monday to Friday 10pm to midnight; **$4.42** (15%) Monday to Friday midnight to 6am, "per hour or part of an hour".
- Counting: the time worked in each band, any part hour rounded up to one more unit. FWO K600139: "Jonnie worked a shift from 5pm to 11.15pm ... worked for 1 hour and 15 minutes after 10pm. Jonnie gets paid the late night additional amount for 2 hours." Each band counted separately. Unpaid breaks inside a band are left out before rounding up (our reading).
- Ordinary hours only: not on overtime, not on a weekday public holiday, not on Saturday or Sunday. Each hour takes the calendar day it falls on (Friday 11pm earns $2.95; Saturday 1am does not; Monday 1am earns $4.42).
- Same dollars for every level, age, apprentice and casual; no casual loading on them.

### Minimum engagement

| Who | Minimum | Clause |
|---|---|---|
| Casual | 2 consecutive hours paid each time | 11.3 |
| Part time | 3 hours a day (worded as a rostering limit) | 10.7(b) |
| Full time | 6 ordinary hours a day (worded as a rostering limit) | 15.1(a) |
| Anyone on a public holiday | 4 hours full and part time, 2 hours casual | 24.4(a), (b) |
| Work on a rostered day off | 4 hours | 23.1(e) |
| School students | No 1.5 hour rule | — |

Engine reading (house rule, never understate): a short full time or part time day is topped up to 6 or 3 hours at the ordinary rate for that time, not counted toward overtime, and flagged on the roster.

### Breaks (clause 16, Table 2)

| Hours worked in a day | Breaks |
|---|---|
| Under 5 | None |
| 5 up to 10 | One unpaid meal break of at least 30 minutes, after the first hour and within the first 6 (6.5 by a 16.4 agreement). If the meal break is rostered later than 5 hours in, one extra 20 minute paid meal break within the first 5 hours. |
| More than 10 | As above, plus two 20 minute paid rest breaks |

- Extra 20 minute paid rest break after more than 5 continuous hours following a meal break (16.7), and after more than 2 hours of overtime past the roster (16.8).
- **Late or missed meal break** (16.5, 16.6): 50% of the ordinary hourly rate extra, from when the break was due (or 6 hours in) until it is given or the shift ends, on top of other penalties (24.3(b)). Casuals: 50% of the rate without the casual loading. Juniors: 50% of the rate they are paid. Costed once actual hours exist (Ticket 8); the roster can only warn.

### Rest between shifts

- Full and part time: 10 hours between ordinary hours one day and the next, 8 on a roster changeover (15.1(e)). **No payment for a breach.**
- After overtime (any employee): the 8 hour rule above (23.2), paid at overtime rates.

### Public holidays (clauses 24.2, 24.4, 30)

- Every hour, ordinary or overtime: **225%** full and part time, **250%** casual.
- Paid at least 4 hours (full and part time) or 2 hours (casual); continuous hours on the day before or after count toward it (24.4(a) to (c)).
- Full and part time, by agreement: 125% plus equal paid time off or annual leave instead (24.4(d)).
- **Christmas Day on a weekend that is not a public holiday** (24.4(f), (g)): full and part time get the higher of 125% and the weekend rate (125% Saturday, 150% Sunday) plus a substitute day off. Casuals get their normal weekend rate.
- Full timer's rostered day off on a public holiday: an extra day's pay, a day off within 28 days, or an extra day of annual leave (30.3).

### Allowances (clause 21, Schedule C; ppc 01 Jul 2026)

**Event based:**

| Allowance | Amount | Clause |
|---|---|---|
| Overtime meal: more than 2 hours of overtime without notice the day before (or a meal is supplied) | $17.42 per occasion | 21.2(a) |
| Overtime meal: told of overtime, brought a meal, overtime then cancelled or 2 hours or less | $17.42 | 21.2(b) |
| Split shift, full and part time only, broken working day | $5.60 for each separate work period of 2 hours or more | 21.3(b) |
| Late night / early morning | $2.95 / $4.42 per hour or part (see above) | 24.2 |
| Distant work, travel time | minimum hourly rate for travel both ways | 21.6(a) |
| Distant work, 80 km or more | transport cost both ways | 21.6(b) |

**Person based:**

| Allowance | Amount | Clause |
|---|---|---|
| Tools, cooks and apprentice cooks providing their own | $2.03 a day or part day, up to $9.94 a week | 21.4(a) |
| Laundry of special clothing | weekly amount agreed, or cost reimbursed | 21.5(c) |
| Higher duties, 2 or more hours in a day | higher level's rate for the whole day (less than 2 hours: for that time) | 18.8 |

No first aid, liquor licence, Broken Hill, cold work, vehicle, late night transport or recall allowance in this award.

### Other rules affecting wage calculation

- **No shiftwork or baking schemes.** No recall clause.
- **Annualised wage** (clause 20): full time only, at least 25% above the minimum x 52. Not costed by Eebra (shown as "not costed").
- **Annual leave loading** (25.3): flat 17.5%.
- **Pay period rule:** rates apply from the first full pay period starting on or after 01 July each year (pay guide).
- **Adult rate** from age 21 (clause 2).

---

## MA000009 Hospitality Industry (General) Award

Researched 18 December 2026 (push 3B), same method as Restaurant. Award text comparison in `ma000009-award-reconciled.md`: every dollar figure and percentage matched between the two agents; three disagreements were settled against the source (listed below where they matter).

### Coverage (clause 4)

- Hotels, motels, boarding establishments, serviced apartments, caravan parks, ski lodges, hostels, wine bars, taverns, liquor booths, resorts, caterers, casinos, and restaurants and function areas operated in or in connection with those premises (4.2).
- Excluded: registered clubs (Clubs award), boarding schools, hospitals, councils, restaurants covered by the Fast Food, Clubs or Restaurant awards, petrol sales, theme parks, in flight catering, contract security (4.4(d)).
- Coverage by business type: pub, hotel, motel, small bar, casino and contract caterer are Hospitality. A restaurant or café inside a hotel takes this award even when leased to another company.

### Classifications (clause 14, 18, Schedule A)

Seven general levels across many streams, plus a separate casino ladder and hotel managers. Standard rate: Level 4 ($1,119.10 weekly, $29.45 hourly).

| Level | Grades (Table 3) |
|---|---|
| Introductory | none (new entrant, up to 3 months plus up to 3 by agreement, A.1) |
| 1 | F&B attendant grade 1; Guest service grade 1; Kitchen attendant grade 1 |
| 2 | Clerical grade 1; Cook grade 1; Door person/security officer grade 1; F&B attendant grade 2; Front office grade 1; Gardener grade 1; Guest service grade 2; Kitchen attendant grade 2; Leisure attendant grade 1; Storeperson grade 1 |
| 3 | Clerical grade 2; Cook grade 2; F&B attendant grade 3; Fork-lift driver; Front office grade 2; Gardener grade 2; Guest service grade 3; Handyperson; Kitchen attendant grade 3; Leisure attendant grade 2; Storeperson grade 2; Timekeeper/security officer grade 2 |
| 4 | Clerical grade 3; Cook (tradesperson) grade 3; F&B attendant (tradesperson) grade 4; Front office grade 3; Gardener grade 3 (tradesperson); Guest service grade 4; Leisure attendant grade 3; Storeperson grade 3 |
| 5 | Clerical supervisor; Cook (tradesperson) grade 4; F&B supervisor; Front office supervisor; Gardener grade 4 (tradesperson); Guest service supervisor |
| 6 | Cook (tradesperson) grade 5 |

- Tradesperson grades need a completed apprenticeship or trade test (A.2.1(d), A.2.2(f)), so a junior in one is trade qualified.
- AQF Certificate III or higher in the work means at least Level 4 (clause 2 note 1).
- Casino gaming ladder (Table 4) and Managerial staff (Hotels) below.

### Adult full-time and part-time rates (ppc 01 Jul 2026, Table 3)

| Level | Weekly rate | Hourly rate |
|---|---|---|
| Introductory | $978.10 | $25.74 |
| 1 | $1,004.90 | $26.44 |
| 2 | $1,029.10 | $27.08 |
| 3 | $1,062.90 | $27.97 |
| 4 | $1,119.10 | $29.45 |
| 5 | $1,189.40 | $31.30 |
| 6 | $1,221.10 | $32.13 |

Casino gaming (Table 4):

| Level | Grades | Weekly | Hourly | Casual hourly |
|---|---|---|---|---|
| Introductory | none | $993.00 | $26.13 | $32.66 |
| 1 | Casino electronic gaming grade 1 | $1,050.20 | $27.64 | $34.55 |
| 2 | Electronic gaming grade 2; Equipment technician grade 1; Table gaming grade 1; Customer liaison officer; Gaming finance grade 1 | $1,084.10 | $28.53 | $35.66 |
| 3 | Equipment technician grade 2; Gaming finance grade 2; Security officer grade 1 | $1,119.10 | $29.45 | $36.81 |
| 3A | Table gaming grade 2 | $1,171.70 | $30.83 | $38.54 |
| 4 | Equipment technician grade 3; Gaming finance grade 3; Security officer grade 2 | $1,189.40 | $31.30 | $39.13 |
| 5 | Table gaming grade 3; Gaming finance grade 4 | $1,224.70 | $32.23 | $40.29 |
| 6 | Table gaming grade 4; Gaming finance grade 5; Surveillance operator | $1,260.00 | $33.16 | $41.45 |

Managerial staff (Hotels) (18.2): minimum $63,617 a year ($1,223.40 a week, $32.19 an hour). On salaries absorption (paid at least 125% of that) overtime, penalties, allowances and breaks do not apply (25.2). **Not costed by Eebra.**

### Adult casual rates

| Level | Casual hourly rate |
|---|---|
| Introductory | $32.18 |
| 1 | $33.05 |
| 2 | $33.85 |
| 3 | $34.96 |
| 4 | $36.81 |
| 5 | $39.13 |
| 6 | $40.16 |

### Casual loading

**25%** of the ordinary hourly rate for each hour worked (11.1). The ordinary hourly rate includes all purpose allowances (clause 2), so the loading applies to those too. Built into the casual penalty columns, not added to overtime except on a public holiday.

### Junior percentages (clause 18.4, Tables 5 and 6, ppc 31 Dec 2023)

| Age | Table 5, juniors other than office | Table 6, junior office employees |
|---|---|---|
| Under 16 | 50% | 45% |
| 16 | 50% | 55% |
| 17 | 60% | 65% |
| 18 | 70% | 75% |
| 19 | 85% | 90% |
| 20 | 100% | 100% |

- Table 5's first band is "under 17" (so 15 and 16 are both 50%); Table 6 splits under 16 and 16.
- **Junior office employees** use Table 6: clerical and front office grades, as the pay guide lays them out (the term is not defined in the award; medium).
- **Applies at every level** (18.4(a)), **except**: tradesperson grades (always trade qualified, so adult rate; the pay guide prints no junior rows for them); a trade qualified junior (adult rate of their level); a liquor service employee (13.5, anyone who sells, serves or delivers alcohol, waiters included, adult rate).
- **Junior casino staff** use Table 5 on the casino ladder; the pay guide prints casino junior rows only at 18 and 19.
- **Rounding:** junior hourly = round(adult hourly x %) (191 of 191 pay guide cells; unlike Restaurant). Junior casual = round(junior hourly x 125%). The award states no junior rounding.
- Under 18s must not be required to work more than 10 hours in a shift (13.3).

### Junior rates, other than office (hourly, ppc 01 Jul 2026)

| Level | FT/PT under 17 | FT/PT 17 | FT/PT 18 | FT/PT 19 | Casual under 17 | Casual 17 | Casual 18 | Casual 19 |
|---|---|---|---|---|---|---|---|---|
| Introductory | $12.87 | $15.44 | $18.02 | $21.88 | $16.09 | $19.30 | $22.53 | $27.35 |
| 1 | $13.22 | $15.86 | $18.51 | $22.47 | $16.53 | $19.83 | $23.14 | $28.09 |
| 2 | $13.54 | $16.25 | $18.96 | $23.02 | $16.93 | $20.31 | $23.70 | $28.78 |
| 3 | $13.99 | $16.78 | $19.58 | $23.77 | $17.49 | $20.98 | $24.48 | $29.71 |
| 4 (non trade grades) | $14.73 | $17.67 | $20.62 | $25.03 | $18.41 | $22.09 | $25.78 | $31.29 |
| 5 (supervisors) | $15.65 | $18.78 | $21.91 | $26.61 | $19.56 | $23.48 | $27.39 | $33.26 |

Casino juniors (18 and 19 only):

| Casino level | FT/PT 18 | FT/PT 19 | Casual 18 | Casual 19 |
|---|---|---|---|---|
| Introductory | $18.29 | $22.21 | $22.86 | $27.76 |
| 1 | $19.35 | $23.49 | $24.19 | $29.36 |
| 2 | $19.97 | $24.25 | $24.96 | $30.31 |
| 3 | $20.62 | $25.03 | $25.78 | $31.29 |
| 3A | $21.58 | $26.21 | $26.98 | $32.76 |
| 4 | $21.91 | $26.61 | $27.39 | $33.26 |
| 5 | $22.56 | $27.40 | $28.20 | $34.25 |
| 6 | $23.21 | $28.19 | $29.01 | $35.24 |

### Junior rates, office employees (hourly, ppc 01 Jul 2026)

| Level | FT/PT under 16 | 16 | 17 | 18 | 19 | Casual under 16 | 16 | 17 | 18 | 19 |
|---|---|---|---|---|---|---|---|---|---|---|
| Introductory | $11.58 | $14.16 | $16.73 | $19.31 | $23.17 | $14.48 | $17.70 | $20.91 | $24.14 | $28.96 |
| 2 | $12.19 | $14.89 | $17.60 | $20.31 | $24.37 | $15.24 | $18.61 | $22.00 | $25.39 | $30.46 |
| 3 | $12.59 | $15.38 | $18.18 | $20.98 | $25.17 | $15.74 | $19.23 | $22.73 | $26.23 | $31.46 |
| 4 | $13.25 | $16.20 | $19.14 | $22.09 | $26.51 | $16.56 | $20.25 | $23.93 | $27.61 | $33.14 |
| 5 | $14.09 | $17.22 | $20.35 | $23.48 | $28.17 | $17.61 | $21.53 | $25.44 | $29.35 | $35.21 |

Rounding note: some junior casual penalty cells are computed by Fair Work from the unrounded base (under 17 casual Level 2 public holiday $33.85 = 250% of $13.54, not 200% of $16.93). The engine's per piece rounding may differ by a cent.

### Apprentice rates (clause 19)

Percent of the standard weekly rate, / 38 for the hourly rate.

| Cooking and other trades (Table 7) | % | Weekly | Hourly | Adult apprentice hourly |
|---|---|---|---|---|
| 1st year | 55 | $615.51 | $16.20 | $23.56 |
| 2nd year | 65 | $727.42 | $19.14 | $25.74 |
| 3rd year | 80 | $895.28 | $23.56 | $25.74 |
| 4th year | 95 | $1,063.15 | $27.98 | $27.98 |

| Waiting trade (Table 10, 2 years) | How | Weekly | Hourly | Adult apprentice hourly |
|---|---|---|---|---|
| 1st 6 months | 70% | $783.37 | $20.62 | $23.56 |
| 2nd 6 months | 85% | $951.24 | $25.03 | $25.03 |
| 3rd 6 months | midway between F&B grade 2 and standard | $1,074.10 | $28.27 | $28.27 |
| 4th 6 months | midway between 3rd 6 months and standard | $1,096.60 | $28.86 | $28.86 |

- Competency stages (after 23 Jan 2020): four year and three year (9 month steps) schemes at 55 / 65 / 80 / 95; two year waiting scheme at the Table 10 steps (19.1(c), 19.2(c)).
- Proficiency: cooking as Restaurant (19.3); waiting, standard rate in the latter half of the 2nd year (19.4).
- Adult apprentices (started on or after 1 Jan 2014, 19.5): 1st year the greater of 80% of standard or the junior rate; later years the greater of the lowest Table 3 rate or the junior rate. Existing employees keep their old classification rate.
- Completed apprentices: at least the standard rate (19.1(a), 19.2(a)). No casual apprentice table.

### Ordinary hours of work (clause 15)

- **Full time** (15.1(b)): average 38 a week in one of these arrangements: 19 day month of 8 hours; 4 x 8 + 1 x 6; 4 x 9.5; 5 x 7h36m; 76 hours per 2 weeks (4 days off per 2 weeks); 152 hours per 4 weeks (8 days off; each day worked past 20 in the 4 weeks is overtime, 15.1(d)); 160 hours per 4 weeks with an accrued day off (15.1(e)); or any combination. Every arrangement: at least 6 and at most 11.5 ordinary hours a day, the 48 hour break after more than 3 days in a row over 10 hours, at most 8 such days in 4 weeks, 12 hour spread for split shifts (15.1(c)).
- **Part time** (15.2, 10.7): 3 to 11.5 ordinary hours a day, inside written availability, 2 days off each week, same long day and spread limits.
- **Casual** (11.2): at most 12 hours a day or shift and 38 a week (averaged over a roster cycle of up to 4 weeks).
- Rosters: name, start and finish; changes by agreement or 7 days' notice (15.5).
- Remote location catering (15.3) and make up time (15.4) exist; not relevant to Eebra's customers.

### Span of ordinary hours

**None.** Time of day only changes the penalty.

### Overtime (clauses 10.13, 11.4, 28)

Triggers:
- **Full time** (28.2(a)): time past the ordinary hours of their agreed 15.1 arrangement. Averaging arrangements (76 per 2 weeks, 152 or 160 per 4 weeks) allow days up to 11.5 hours; fixed day arrangements (such as 5 x 7h36m) make time past that day length overtime. Engine reading: needs the full timer's day length as a staff setting; never understate default is the day's standing shift hours, or 7.6 hours when there is none.
- **Part time** (10.13(b)): past 38 a week (averaged over the roster cycle), past 11.5 a day, or past **the rostered hours**. Extra hours rostered beyond the guaranteed hours are ordinary; **no written agreement test**.
- **Casual** (11.4): past 12 hours a day or shift, or past 38 a week (averaged over a roster cycle of up to 4 weeks).
- **Rostered day off or accrued day off**, full and part time: 200%, at least 4 hours (28.2(d) to (f)).
- **No 8 hour break after overtime rule** (unlike Restaurant).
- Overtime on each day stands alone (28.3).

Rates (Table 13 and Schedule B, % of the ordinary hourly rate):

| Overtime worked on | Full time and part time | Casual (no casual loading except public holiday) |
|---|---|---|
| Monday to Friday, first 2 hours | **150%** | **150%** |
| Monday to Friday, after 2 hours | **200%** | **200%** |
| Saturday and Sunday (midnight Friday to midnight Sunday) | **200%** | **200%** |
| Rostered or accrued day off | **200%** | none printed |
| Public holiday | **225%** | **250%** |

Weekend overtime is 200% from the first hour. Time off instead of overtime (28.5) is hour for hour.

### Penalty rates on ordinary hours (clause 29, Table 14)

| Time worked | Full time and part time | Casual |
|---|---|---|
| Monday to Friday, 7am to 7pm | 100% | 125% |
| Monday to Friday, 7pm to midnight | 100% plus $2.95 | 125% plus $2.95 |
| Monday to Friday, midnight to 7am | 100% plus $4.42 | 125% plus $4.42 |
| Saturday | **125%** | **150%** |
| Sunday | **150%** | **175%** |
| Public holiday | **225%** | **250%** |

- Casual column includes the loading. Casual Sunday is 175% at every level (unlike Restaurant).
- **Not cumulative** (29.3(b)): only the highest applicable penalty. The meal break penalty is paid on top (29.3(c)).

### Flat evening and night amounts (29.2, Schedule C.3)

- **$2.95** Monday to Friday 7pm to midnight; **$4.42** Monday to Friday midnight to 7am, "per hour or part of an hour".
- Counting as Restaurant: time worked in each band, part hour rounded up. FWO K600027: "Jana worked a shift from 5pm to 9.15pm ... worked for 2 hours and 15 minutes after 7pm. Jana gets paid the evening additional amount for 3 hours." Example: Monday 10pm to Tuesday 2am = 2 x $2.95 + 2 x $4.42 = $14.74.
- Ordinary hours only, Monday to Friday only, not on a weekday public holiday (29.3(b)). Same dollars for everyone, no casual loading.
- Loaded rate staff still get them outside 7am to midnight (Schedule I.5.5 example).

### Minimum engagement

| Who | Minimum | Clause |
|---|---|---|
| Casual | 2 consecutive hours paid each time | 11.3 |
| Part time | 3 ordinary hours a day (rostering limit) | 15.2(a) |
| Full time | 6 ordinary hours a day (rostering limit) | 15.1(c)(i) |
| Anyone on a public holiday | 4 hours full and part time, 2 hours casual | 29.4(a), (b) |
| Work on a rostered or accrued day off | 4 hours | 28.2(e) |
| School students | No 1.5 hour rule | — |

Engine reading: same house rule as Restaurant (top up 6 or 3 hours at the ordinary rate, not counted toward overtime, flagged).

### Breaks (clause 16, Table 2)

| Hours worked in a shift | Breaks |
|---|---|
| 5 or less | None |
| More than 5 up to 6 | Elective unpaid meal break up to 30 minutes, if the employee asks in writing (16.4) |
| More than 6 up to 8 | Unpaid meal break of at least 30 minutes, after the first 2 hours and within the first 6 |
| More than 8 up to 10 | As above, plus one 20 minute paid rest break (or two 10 minute) |
| More than 10 | As above, plus two 20 minute paid rest breaks |

- Extra 20 minute paid rest break after more than 5 continuous hours past the meal break, or more than 2 hours of overtime (16.7).
- **Meal break not allowed** (16.5, 16.6): on a shift over 6 hours, 50% of the ordinary hourly rate extra from 6 hours in until the break or shift end, on top of penalties (29.3(c)). Award example: Mary, $20 an hour, Sunday: $30 + $10 = $40 an hour. Casuals: 50% of the rate without the loading (FWO K600026). Costed in Ticket 8; the roster warns.

### Rest between shifts

Full and part time: 10 hours between ordinary hours one day and the next, 8 on a roster changeover (15.5(e)). **No payment for a breach.** Warn only.

### Public holidays (clauses 29, 35)

- Every hour, ordinary or overtime: **225%** full and part time, **250%** casual (Table 14, Schedule B).
- Paid at least 4 hours (full and part time) or 2 hours (casual); continuous hours on the day before or after count (29.4(a) to (c)).
- Full and part time, by agreement: 125% plus equal paid time off or annual leave (29.4(d), (e)).
- **Christmas Day on a weekend that is not a public holiday** (29.4(f), (g)): as Restaurant, the higher of 125% and the weekend rate, plus a substitute day off.
- Full timer's rostered or accrued day off on a public holiday: extra day's pay, alternative day, or extra annual leave day (35.3).
- Part timer rostered on a public holiday may be absent and still be paid the ordinary hours (35.4).

### Allowances (clause 26, Schedule C; ppc 01 Jul 2026)

**All purpose** (added to the rate before penalties, overtime and casual loading, 26.2): fork-lift driver $0.44 an hour (26.3(a)); airport catering supervisory $22.38 to $58.19 a week by team size (26.13; the pay guide prints them hourly, $0.59 to $1.53; the award governs).

**Event based:**

| Allowance | Amount | Clause |
|---|---|---|
| Split shift, full and part time only, gap of 2 to 3 hours | $3.69 a day | 26.14(b)(i) |
| Split shift, full and part time only, gap of more than 3 hours | $5.60 a day | 26.14(b)(ii) |
| Overtime meal, full and part time: more than 2 hours of overtime without notice the day before | $17.42 per occasion (or a meal supplied) | 26.4 |
| Evening / night | $2.95 / $4.42 per hour or part (see above) | 29.2 |
| Working late or early, no regular transport | reasonable transport cost | 26.8, 26.9 |
| Working more than 80 km away | fares | 26.10 |
| Airport catering travel | $8.65 a day | 26.11 |
| Overnight stay | $67.15 plus 150% for work over 1 hour; not hours worked. **Out of scope** (not a roster shift) | 26.15 |

**Person based:**

| Allowance | Amount | Clause |
|---|---|---|
| First aid, full time | $13.43 a week | 26.12 |
| First aid, part time or casual | $2.69 a day, up to $13.43 a week | 26.12 |
| Fork-lift, legacy (part time or casual employed before 23 Jan 2020) | $3.36 a day up to $16.79 a week, all purpose. **Not costed** (per day all purpose amount has no hourly form) | 26.3(b) |
| Tools, cooks and apprentice cooks | $2.03 a day up to $9.94 a week | 26.5(a) |
| Laundry, catering employer | $6.16 a week full time; $2.10 per uniform part time or casual | 26.6(d) |
| Laundry, motel | $2.46 per uniform up to $7.65 a week | 26.6(e) |
| Laundry, others | agreed weekly amount or cost | 26.6(c) |
| Managerial staff vehicle | $1.01 per km | 26.7 |
| Higher duties, 2 or more hours in a day | higher rate for the whole day (less: for that time). **Not for F&B attendant grades 2 and 3** | 22 |

No liquor licence, cold work, Broken Hill or recall allowance in this award.

### Other rules affecting wage calculation

- **No shiftwork or baking schemes.** No recall clause.
- **Loaded rate arrangements** (Schedule I): full time adults at Level 3 and above, 110.20% to 131.05% replacing most overtime and penalties within set limits (Level 3 Monday to Friday 40 hours is its own 110.30% column, $30.85). **Not costed by Eebra.**
- **Annualised wage** (clause 24): full time only. **Not costed.**
- **Waiting more than 15 minutes for cash or cheque pay**: overtime rate for the wait (23.4). Not a roster cost.
- **Accommodation and meal deductions** (clause 37): allowed with consent. Not a roster cost.
- **Pay period rule:** rates apply from the first full pay period starting on or after 01 July each year.
- **Adult rate** from age 21 (clause 2).

---

## Public holidays

Each store picks its state. Part-day public holidays (Christmas Eve evening in some states, New Year's Eve evening in NT and SA) apply only during the declared window and attract the public holiday penalty rate during that window.

### 2026

#### Australian Capital Territory (ACT)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Canberra Day | Monday 9 March 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Saturday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| Additional holiday for Anzac Day | Monday 27 April 2026 | Substitute |
| Reconciliation Day | Monday 1 June 2026 | |
| King's Birthday | Monday 8 June 2026 | |
| Labour Day | Monday 5 October 2026 | |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |

#### New South Wales (NSW)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Saturday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| Additional holiday for Anzac Day | Monday 27 April 2026 | Substitute |
| King's Birthday | Monday 8 June 2026 | |
| Labour Day | Monday 5 October 2026 | |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |

#### Northern Territory (NT)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Saturday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| May Day | Monday 4 May 2026 | |
| King's Birthday | Monday 8 June 2026 | |
| Picnic Day | Monday 3 August 2026 | |
| Christmas Eve | Thursday 24 December 2026, 7pm to midnight | Part-day |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |
| New Year's Eve | Thursday 31 December 2026, 7pm to midnight | Part-day |

#### Queensland (QLD)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Good Friday | Friday 3 April 2026 | |
| The day after Good Friday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| Labour Day | Monday 4 May 2026 | |
| Royal Queensland Show | Wednesday 12 August 2026 | Brisbane area only |
| King's Birthday | Monday 5 October 2026 | |
| Christmas Eve | Thursday 24 December 2026, 6pm to midnight | Part-day |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |

#### South Australia (SA)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Adelaide Cup Day | Monday 9 March 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Saturday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| King's Birthday | Monday 8 June 2026 | |
| Labour Day | Monday 5 October 2026 | |
| Christmas Eve | Thursday 24 December 2026, 7pm to midnight | Part-day |
| Christmas Day | Friday 25 December 2026 | |
| Proclamation Day holiday | Saturday 26 December 2026 | |
| Additional holiday for Proclamation Day | Monday 28 December 2026 | Substitute |
| New Year's Eve | Thursday 31 December 2026, 7pm to midnight | Part-day |

#### Tasmania (TAS)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Royal Hobart Regatta | Monday 9 February 2026 | Only in certain areas including Hobart |
| Eight Hours Day | Monday 9 March 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Easter Tuesday | Tuesday 7 April 2026 | Tasmanian Public Service generally |
| Anzac Day | Saturday 25 April 2026 | |
| King's Birthday | Monday 8 June 2026 | |
| Royal Hobart Show | Thursday 22 October 2026 | Only in certain areas including Hobart |
| Recreation Day | Monday 2 November 2026 | Only in areas that don't observe Royal Hobart Regatta |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Monday 28 December 2026 | |

#### Victoria (VIC)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Labour Day | Monday 9 March 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Saturday before Easter Sunday | Saturday 4 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| King's Birthday | Monday 8 June 2026 | |
| Friday before the AFL Grand Final | Friday 25 September 2026 | |
| Melbourne Cup | Tuesday 3 November 2026 | Some regional areas hold it on a different date |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |

#### Western Australia (WA)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Thursday 1 January 2026 | |
| Australia Day | Monday 26 January 2026 | |
| Labour Day | Monday 2 March 2026 | |
| Good Friday | Friday 3 April 2026 | |
| Easter Sunday | Sunday 5 April 2026 | |
| Easter Monday | Monday 6 April 2026 | |
| Anzac Day | Saturday 25 April 2026 | |
| Additional holiday for Anzac Day | Monday 27 April 2026 | Substitute |
| Western Australia Day | Monday 1 June 2026 | |
| King's Birthday | Monday 28 September 2026 | Some regional areas hold it on a different date |
| Christmas Day | Friday 25 December 2026 | |
| Boxing Day | Saturday 26 December 2026 | |
| Additional holiday for Boxing Day | Monday 28 December 2026 | Substitute |

### 2027

#### Australian Capital Territory (ACT)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Canberra Day | Monday 8 March 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Saturday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Additional holiday for Anzac Day | Sunday 25 April 2027 | ACT declares extra day because Anzac falls on Sunday |
| Anzac Day | Monday 26 April 2027 | |
| Reconciliation Day | Monday 31 May 2027 | |
| King's Birthday | Monday 14 June 2027 | |
| Labour Day | Monday 4 October 2027 | |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |

#### New South Wales (NSW)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Saturday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Sunday 25 April 2027 | |
| Additional holiday for Anzac Day | Monday 26 April 2027 | Substitute |
| King's Birthday | Monday 14 June 2027 | |
| Labour Day | Monday 4 October 2027 | |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |

#### Northern Territory (NT)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Saturday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Monday 26 April 2027 | |
| May Day | Monday 3 May 2027 | |
| King's Birthday | Monday 14 June 2027 | |
| Picnic Day | Monday 2 August 2027 | |
| Christmas Eve | Friday 24 December 2027, 7pm to midnight | Part-day |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |
| New Year's Eve | Friday 31 December 2027, 7pm to midnight | Part-day |

#### Queensland (QLD)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Good Friday | Friday 26 March 2027 | |
| The day after Good Friday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Monday 26 April 2027 | |
| Labour Day | Monday 3 May 2027 | |
| Royal Queensland Show | Wednesday 11 August 2027 | Brisbane area only |
| King's Birthday | Monday 4 October 2027 | |
| Christmas Eve | Friday 24 December 2027, 6pm to midnight | Part-day |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |

#### South Australia (SA)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Adelaide Cup Day | Monday 8 March 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Saturday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Sunday 25 April 2027 | |
| King's Birthday | Monday 14 June 2027 | |
| Labour Day | Monday 4 October 2027 | |
| Christmas Eve | Friday 24 December 2027, 7pm to midnight | Part-day |
| Christmas Day | Saturday 25 December 2027 | |
| Proclamation Day holiday | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Proclamation Day | Tuesday 28 December 2027 | Substitute |
| New Year's Eve | Friday 31 December 2027, 7pm to midnight | Part-day |

#### Tasmania (TAS)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Royal Hobart Regatta | Monday 8 February 2027 | Only in certain areas |
| Eight Hours Day | Monday 8 March 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Easter Tuesday | Tuesday 30 March 2027 | Tasmanian Public Service generally |
| Anzac Day | Sunday 25 April 2027 | |
| King's Birthday | Monday 14 June 2027 | |
| Royal Hobart Show | Thursday 21 October 2027 | Only in certain areas including Hobart |
| Recreation Day | Monday 1 November 2027 | Only in areas that don't observe Royal Hobart Regatta |
| Christmas Day | Saturday 25 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Boxing Day | Tuesday 28 December 2027 | |

#### Victoria (VIC)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Labour Day | Monday 8 March 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Saturday before Easter Sunday | Saturday 27 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Sunday 25 April 2027 | |
| King's Birthday | Monday 14 June 2027 | |
| Friday before the AFL Grand Final | Date to be proclaimed | Subject to AFL schedule |
| Melbourne Cup | Tuesday 2 November 2027 | Some regional areas hold it on a different date |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |

#### Western Australia (WA)

| Holiday | Date | Notes |
|---|---|---|
| New Year's Day | Friday 1 January 2027 | |
| Australia Day | Tuesday 26 January 2027 | |
| Labour Day | Monday 1 March 2027 | |
| Good Friday | Friday 26 March 2027 | |
| Easter Sunday | Sunday 28 March 2027 | |
| Easter Monday | Monday 29 March 2027 | |
| Anzac Day | Sunday 25 April 2027 | |
| Additional holiday for Anzac Day | Monday 26 April 2027 | Substitute |
| Western Australia Day | Monday 7 June 2027 | |
| King's Birthday | Monday 27 September 2027 | Some regional areas hold it on a different date |
| Christmas Day | Saturday 25 December 2027 | |
| Boxing Day | Sunday 26 December 2027 | |
| Additional holiday for Christmas Day | Monday 27 December 2027 | Substitute |
| Additional holiday for Boxing Day | Tuesday 28 December 2027 | Substitute |

---

## Implicit sanity checks

- Retail Level 1 casual hourly $34.76 / Retail Level 1 permanent hourly $27.81 = 1.2500. Matches the stated casual loading of 25%.
- Fast Food Level 1 casual hourly $34.76 / Fast Food Level 1 permanent hourly $27.81 = 1.2500. Same 25%.
- Retail Level 1 Sunday permanent $41.72 / $27.81 = 1.4999. Matches the stated Sunday penalty of 150%.
- Retail Level 1 public holiday permanent $62.57 / $27.81 = 2.2500. Matches 225%.
- Fast Food Level 1 Saturday and Sunday both $34.76 (= 125%): matches "Level 1 Sunday is the same as Saturday" rule.

The dollar amounts in the pay guide, the percentages in the award text, and the base hourly rates line up. No cross-source disagreement.

---

## Interpretations checked against Fair Work sources (17 Dec 2026)

Where the award text alone left a question, a research agent fetched official Fair Work sources. A second agent checked the same questions on its own.

- **Retail casual paid during a rest breach (clause 16.6(b)): 225%.** That is 200% of the minimum hourly rate plus the 25% casual loading. FWO news, 23 May 2024: "All hours worked without this necessary break are paid at 200% of their minimum hourly rate until they get the minimum break of 12 hours (or 10 by agreement) ... Casuals also get their casual loading, calculated on their minimum hourly rate." https://www.fairwork.gov.au/newsroom/news/changes-breaks-between-work-periods-retail-award . Public holiday hours keep the Table 12 rate (note under 16.6(b)).
- **Retail shift starting the day before a public holiday: holiday rate for the hours on the holiday.** The hours before midnight are paid at the shiftwork rate. FWO K600427: "employees only get public holiday rates for the time worked on the public holiday." https://library.fairwork.gov.au/viewer/?krn=K600427 . A shift that begins on a holiday is paid at the holiday rate for all its hours (25.3(b)). Confidence is medium, because no source covers this exact Retail case.
- **Retail baking production employees on weekends and public holidays get the shiftworker rates.** Saturday 150% (casual 175%), Sunday 175% (casual 200%), public holiday 225% (casual 250%). The 112.5% and 130% baking rates are Monday to Friday only. Schedule B.1.2 and B.2.2 head those columns "All shiftworkers", for both OBPE and BPE. FWO K600196: "Baking production employees get the same penalties as other shiftworkers for working on: Saturdays, Sundays, public holidays." https://library.fairwork.gov.au/viewer/?krn=K600196 . The pay guide's Level 1 "Saturday - shiftworkers" figure is $41.72 (150%).

### Minimum engagement (checked 17 Dec 2026, two research agents, Ticket 7 push 2 step 7)

Clauses: Retail 10.9 (part time, "minimum daily engagement ... 3 consecutive hours"), 11.2 (casual, "3 hours, or 1.5 hours' in the circumstances set out in clause 11.3"), 11.3 (school students). Fast Food 10.2 (part time, "a minimum of 3 consecutive hours on any shift"), 11.3 (casual, "minimum daily engagement ... 3 consecutive hours"). Both agents agreed on every point below. Official sources are silent on the top up rate, split days and overtime counting, so those are our reading.

- **Each shift is topped up on its own.** Confidence low to medium. Retail and Fast Food casual say "daily", Fast Food part time says "any shift". No source deals with two short shifts on one day. Ordinary hours on a day must be continuous (Retail 15.3, Fast Food 13.6), so a split day is flagged for review. Topping up each shift is the reading that never understates cost. [2021] FWC 6228 para 81: "A minimum engagement period and a minimum payment are intrinsically different concepts." https://www.fwc.gov.au/documents/decisionssigned/html/2021fwc6228.htm
- **Top up time is paid as if the person kept working past the finish.** Confidence medium for a whole day rate (Saturday, Sunday, holiday), low across a band edge (a weekday shift ending at 6pm). FWC 6228 para 76: "the employee must be paid as if they had worked for 3 hours." FWO K600014 (Security Award, the closest worked example): a casual sent home after 2 hours "gets paid for 4 hours work at her Saturday pay rate". https://library.fairwork.gov.au/viewer/?krn=K600014 . The engine also never pays a top up minute below the last worked minute's percent, so a rest breach, shiftwork or overtime rate carries on. Top up time that runs past the end of the span of hours is paid as outside span overtime, as if worked (changed 17 Dec 2026 in the audit gate, see "Research answers" below, Q2).
- **Top up hours are not worked hours.** They never count toward the 38 hour cap or a part timer's agreed hours (Retail 10.8 and Fast Food 10.9 are about time worked). They count as ordinary time earnings for super, unless the shift ended in overtime. Confidence low to medium: no source deals with it directly.
- **Paid time, not time on site.** Neither award gives a meal break under 5 hours, so a short shift never has one in practice. The engine checks paid minutes.
- **School students (Retail 11.3 only).** All four conditions are needed ([2011] FWAFB 6251). The whole shift must sit inside 3:00pm to 6:30pm. School holidays and weekends are not days "on which the employee is required to attend school", so the 1.5 hours does not apply then. Casuals only. Fast Food has no such rule (the FWC rejected one, [2017] FWCFB 3541 para 39). The engine uses 1.5 hours only when the shift is marked as a school day, otherwise 3 hours.
- **Full time and juniors.** No minimum for full time in either award. No separate minimum for juniors.
- **Sent home early or leaving early (for Ticket 8, actual hours).** FWO K600439: a casual sent home is owed "their minimum payment for the shift"; a casual who chooses to leave is paid only for time worked ("the remainder of their minimum payment period will be unpaid"). Full and part time staff sent home get "the hours they would normally have worked on that day". https://library.fairwork.gov.au/viewer/?krn=K600439 . The roster engine costs rostered shifts, so this waits for kiosk hours.
- **Super base from 1 July 2026 (Payday Super).** Settled in the audit gate, see "Super base" below.

### Engine audit gate (17 Dec 2026, Ticket 7 push 2 step 8)

93 scenarios in nine slices (A levels, B juniors, C public holidays, D overtime, E Fast Food days and roster times, F rest breach and shiftwork, G allowances and super, H apprentices, higher duties, recall and minimum engagement, I pay period, midnight and daylight saving). Each was hand costed by two agents who read only the award text and never the engine code. The engine matched both within 3 cents on every scenario, after the fixes below. Every scenario is locked in `oracle-audit-scenarios.ts` and run by `oracle-scenarios.test.ts`.

Readings the checkers settled (the engine follows each):

- **Daylight saving (NSW, VIC, ACT, TAS, SA).** Pay the real hours worked on the two change nights: an hour less across the October change, an hour more across April. QLD, NT and WA have none. Scenarios I6 and I7.
- **Super base (Payday Super, from 1 July 2026).** Two research agents agreed: for award staff, "qualifying earnings" equal ordinary time earnings, at 12%. Overtime is out. Allowances for a skill, a duty or working conditions are in (first aid, liquor licence, cold work, cold work below zero, Broken Hill). Expense allowances are out (laundry, car, meals, travel, clothing). The unworked part of a recall (a call back payment) is out. Ordinary minimum engagement top ups are in. The maximum contribution base ($270,830 a year) is never reached by award staff. Each allowance carries `countsForSuper` in the award data.
- **Overtime meal.** The engine counts the overtime at the end of the shift. The strict reading (only overtime more than 1 hour past the usual finish) would pay less, and the manager ticks eligibility anyway, so the engine never understates. Both research agents agreed on the strict reading (Q5 below); revisit once usual finish times are stored. Topped up Fast Food Sunday minimum hours are not worked and never earn a meal.
- **Retail part time guaranteed hours per day (10.5(a)).** Not modelled, only the weekly agreed hours. Push 3 feeds the per day hours from standing shifts or the staff record.
- **Junior data starts 1 Dec 2026.** Weeks before that throw. Fine, because Eebra only costs forward rosters.
- **Birthdays.** The new age applies from the shift date (B9).
- **Rounding ties.** 1007.19 / 38 = 26.505 rounds half up to 26.51 (B12).
- **NSW added days.** 27 and 28 Dec 2027 are both paid at holiday rates; Retail 33.3(b) substitution does not apply (C11).
- **Fast Food shift crossing into Christmas Day** is split at midnight, with no start day rule outside Retail shiftwork (C12).
- **Fast Food Broken Hill** is paid as a full weekly amount even for one casual shift (no pro rata in the text, G5).

Fixes from the clause by clause code review (each has a test): the overtime tiers go in time order, so the first hours of overtime get the first tier; the Fast Food Sunday minimum on a public holiday Sunday is paid at the holiday overtime rate; the long day is the day where it turns the most hours from overtime into ordinary, counting only hours that could be ordinary; a 6 month service date clamps to the month end (31 August reaches 6 months on 28 February); guaranteed hours are still reported for Retail part time when a roster cycle is passed (no averaging there); a shift with the same start and finish, or a break as long as the shift, is refused; a shift that is all overtime leaves no break-length ordinary slice behind.

Known gaps, for later pushes: travel time (Retail 19.5, Fast Food 17.6) needs an input (push 3); per shift agreed hours for part timers need feeding (push 3, `agreedShiftHours`); consecutive days off (Retail 15.7(d)) is a roster condition too, but needs more than one week, so it is a roster warning in push 4.

### Research answers (17 Dec 2026, two agents each, award text and official sources only)

- **Q1. Roster conditions overtime. Both agreed, applied.** Retail Table 10(iii) makes hours "outside the roster conditions prescribed in clause 15" overtime for full time staff. FWO v Woolworths; FWO v Coles [2025] FCA 1092 (Perram J, 5 Sep 2025) at [339] to [356] and [462] confirms that this is a trigger on its own: https://www.judgments.fedcourt.gov.au/judgments/Judgments/fca/single/2025/2025fca1092 .
  - A 6th day is all overtime unless the other week of the two week cycle has 4 ordinary days or fewer (15.7(b) and (c)). The cycle rolls ([446]), so the engine takes `previousWeekWorkedDays` or `nextWeekWorkedDays`. A 7th day is always overtime. Confidence high.
  - A separate block of work later the same day is overtime, because ordinary hours on a day are continuous except for breaks (15.3) and a meal break is at most 60 minutes. The same goes for a recall after the day's roster. Confidence medium, our reading.
  - Fast Food full and part time: a second separate block is "outside the ordinary hours of work" (20.2(d) and 20.3(d) with 13.6). Casuals have no such trigger (20.4). Confidence medium, our reading.
- **Q2. Top up past the span end. The agents split, so we keep span overtime.** One agent read it as the shift's band rate (the top up is not "hours worked"; FWO K600014 pays "the minimum shift duration at their minimum hourly rate for that shift"). The other kept span overtime (a "3 consecutive hours" engagement paid as if worked). No FWO page or FWC decision settles it. Span overtime is the reading that never understates cost. Confidence low.
- **Q3. Tasmania Easter Sunday. Both agreed, data already right.** Not a holiday on 5 April 2026; a statewide holiday from 28 March 2027. Statutory Holidays Act 2000 (Tas) s 4(da), inserted by the Statutory Holidays Amendment Act 2026 (No. 18 of 2026), applied 9 Oct 2026: https://www.legislation.tas.gov.au/view/whole/html/inforce/current/act-2000-096 . FWO lists: https://www.fairwork.gov.au/employment-conditions/public-holidays/2027-public-holidays . Easter Tuesday stays out (public service only). Confidence high.
- **Q4. Higher duties for a junior. Both recommend the adult rate, applied.** 17.5 names "the minimum hourly rate specified in column 3 of Table 4" for the higher classification, the adult rate, with no junior percentage. Reading 17.2(a) as applying the junior percentage to the higher level is possible. The adult rate never understates. No FWO guidance. Confidence low.
- **Q5. Overtime across midnight. Both agreed, applied.** Overtime is "calculated on a daily basis" (Retail 21.2(b)) and Fast Food's Monday to Saturday tiers treat "each day's work" as standing alone (20.6(b)). Each overtime hour takes the tier of the day it falls on: Sunday, public holiday (including the part day holidays on Christmas Eve and New Year's Eve evenings), or Monday to Saturday, where the "first hours" count starts again at midnight. FWO K600427: "employees only get public holiday rates for the time worked on the public holiday" (https://library.fairwork.gov.au/viewer/?krn=K600427). FWO K600564 (Security Award, the closest worked example): the overtime rate resets after midnight, but not back to 150% when the next day is a Sunday or public holiday (https://library.fairwork.gov.au/viewer/?krn=K600564). Confidence medium to high.
  - The overtime meal reading is above, under "Overtime meal".

### Part time agreed hours (17 Dec 2026, Ticket 7 push 3, two agents, award text in force 1 Dec 2026, PR813655 and PR813654)

Both agents read the consolidated award HTML independently and agreed on every point.

- **What is agreed. High.** Retail 10.5: a written "regular pattern of work" with "the number of hours to be worked on each particular day of the week (the guaranteed hours)", start and finish times each day, and meal breaks. Fast Food 10.3: ordinary hours each day, the days of the week, actual start and finish times, meal breaks, the 3 hour minimum, and "that any variation will be in writing". Email or text counts (Retail 10.5 note).
- **Retail trigger is per day, no weekly trigger. High.** 10.8: "For any time worked in excess of their guaranteed hours agreed under clause 10.5 or as varied under clause 10.6 or clause 10.11, the part-time employee must be paid at the overtime rate". Table 10 part time row: past guaranteed hours, or outside the span (since the first full pay period on or after 5 Jul 2024, PR776618). 21.2(b): "Overtime is calculated on a daily basis." The daily ordinary maximum (15.4, 15.5) still binds through 10.3 (medium).
- **Fast Food triggers are per day and per week. High.** 10.9 plus 20.3: past 38 ordinary hours a week (or a 4 week average), past 5 days (6 with the next week exemption), past 11 ordinary hours a day, past the agreed or varied hours, past the regular pattern when no written variation exists, before the rostered start or after the rostered finish, or outside ordinary hours. 20.3(a) prints "(i)" twice in the official text.
- **Extra hours agreed in writing are ordinary hours, penalties still apply. High.**
  - Retail 10.6: a variation "on a temporary or ongoing basis, with effect from a future date or time", recorded in writing before the end of the affected shift (or before it takes effect when it is not about one shift). Note 2: it "cannot result in the employee working 38 or more ordinary hours per week". The award's Sonya example: 2 extra hours agreed by text before working them, "She is not entitled to overtime rates for the additional 2 hours." 10.7: the employer keeps a copy. 10.11 is a yearly request to raise guaranteed hours for good, not an extra hours agreement.
  - Fast Food 10.5 (one rostered shift, recorded "at or by the end of the affected shift", employer keeps a copy) and 10.7 (ongoing or for a set period, recorded "before the variation occurs"). 10.6: with no written record, hours past the regular pattern are overtime. The 38 a week, 11 a day, 5 or 6 day and outside ordinary hours triggers still apply to varied hours.
- **A day outside the pattern is all overtime without a written variation. High.** Guaranteed or agreed hours that day are 0. Retail 10.10 Note 3: guaranteed hours "including the days on which those guaranteed hours are agreed to be worked can only be changed by agreement".
- **A part timer with no written pattern. Not stated, low.** Neither award deems them casual or full time; having no written pattern is the employer's breach of 10.5 or 10.3. Decided with Ibrahim 17 Dec 2026: cost every hour as overtime (never understates) and show a Needs attention Setup line.
- **Lead not read:** FWO v Woolworths; FWO v Coles [2025] FCA 1092 was said to cover part time pattern changes needing writing beforehand (older award numbering). The clauses above settle the costing without it.

Proposed for push 3 step 3, to agree with Ibrahim: a part timer's standing shift for a weekday is their guaranteed hours that day (`agreedShiftHours` = that template's paid hours, 0 with no standing shift). A shift ticked "extra hours agreed in writing" takes its own paid hours as agreed. The weekly agreed figure handed to the engine is the sum of the week's agreed day hours, kept below 38 for Retail and capped by the 38 hour trigger for Fast Food.

### Push 3B research answers (18 Dec 2026, Restaurant and Hospitality, two agents each, agreed on every question)

Raw outputs in `eebra-research\push3b\out\research-g1-*`, `-g2-*`, `-g3-*` (the `-reconciled.md` files compare them).

- **Q1. Overtime on a public holiday. Both awards: 225% full and part time, 250% casual, every hour.** Hospitality Schedule B prints it (high). Restaurant prints no rate (medium); "highest penalty only" and never understate give the same answer.
- **Q2. Christmas Day on a weekend that is not a public holiday. Higher of 125% and the weekend rate** (125% Saturday, 150% Sunday) for full and part time, plus a substitute day off. Casuals outside the clause. Medium. Cannot happen in 2026 or 2027 (every state keeps 25 Dec 2027 as a holiday and adds Monday 27th); build it for later years.
- **Q3. Flat $2.95 and $4.42. Count time worked in each band, round a part hour up.** High, from FWO K600139 (Restaurant) and K600027 (Hospitality), quoted in the award sections. Not on weekday public holidays, not on overtime, same dollars for juniors, apprentices and casuals. Open edge: an unpaid break inside a band is left out before rounding up (our reading).
- **Q4. Part timer hours past the guarantee are ordinary time when rostered.** Both awards. No written agreement needed. Overtime is time past the roster, past 38 a week averaged, or past 11.5 a day. Guaranteed hours (standing shifts) are a weekly paid floor. High (FWO K700267 Zac example, [2017] FWCFB 3541, PR598473 and PR598487). So for these awards the "extra hours agreed in writing" tick is not offered, and a part timer with no standing shifts is not costed as all overtime.
- **Q5. Full timer overtime.** Restaurant: no span; overtime past 11.5 a day, past a 38 average over the agreed cycle, or outside the roster (high on the span, medium on the average). Hospitality: past the agreed 15.1 arrangement's day length; needs a staff setting, default the day's standing shift hours or 7.6 hours (medium).
- **Q6. Break after overtime. Restaurant 23.2(c) only:** less than 8 hours after overtime ended, the whole next shift is at overtime rates by the day it falls on, tiers restarting each day (medium; 200% throughout would be the never understate extreme). Hospitality has no such rule (high).
- **Q7. Daily minimums.** Casual 2 hours is a paid minimum (high). Full time 6 and part time 3 are worded as roster limits (low that they are paid minimums). House rule: top up to 6 or 3 at the ordinary rate, not counted toward overtime, flagged on the roster.
- **Q8. Juniors.** Percentages apply at every level in both awards. Hospitality tradesperson grades have no junior rate. Restaurant tradesperson grades can be reached by "appropriate level of training", so juniors there get junior rates unless marked trade qualified. Trade qualified juniors: adult rate of their level (medium, pay guide line). **Superseded by the push 3B audit:** anyone who completed a full apprenticeship gets at least the standard rate (Level 4), at any level and age (Restaurant 18.3(a)(i), Hospitality 19.1(a), 19.2(a)). Liquor service: any junior who sells, serves or delivers alcohol, waiters too (Restaurant high, [2018] FWCFB 7263; Hospitality medium). Junior office (Hospitality Table 6): clerical and front office grades as the pay guide does (medium). Not taken: paying the higher of Tables 5 and 6 (only differs under 16).
- **Q9. Meal break not allowed (50% extra).** Casuals: 50% of the rate without the loading (Hospitality high, Restaurant medium). Paid on top of overtime and penalty rates. Juniors: 50% of what they are paid. Worked examples: casual Level 2, Sunday 10am to 6pm with no break: Restaurant $352.04, Hospitality $406.20. Costed in Ticket 8; the roster warns.
- **Coverage.** Two agents, 40 business types, no disagreement (see each award's Coverage). A café or restaurant inside a hotel or club takes the venue's award even when leased. Takeaway bakery: Retail or Fast Food, the owner picks.
- **Settled against the source** (`ma000009-award-reconciled.md`): the Hospitality legacy daily fork-lift allowance is all purpose (not costed); overnight stays are out of scope; the Hospitality loaded rate Level 3 $30.85 is right (110.30% of $27.97).

Not costed in either award (show "not costed" with the reason): annualised wage staff, Hospitality loaded rate staff, hotel managers on salaries absorption, the legacy daily fork-lift allowance.

---

## Push 3B audit gate (19 Dec 2026)

**Scenarios.** 57 shifts and weeks (`oracle-audit-3b-scenarios.ts`): RA (Restaurant levels, juniors, alcohol service, apprentices, public holidays in NSW, SA part day and VIC), RB (Restaurant overtime by type, Saturday tiers, 8 hour break after overtime, rostered day off, flat late night and early morning amounts, split shifts, daily minimums, tools, overtime meal, higher duties), HA (Hospitality tradesperson, office, casino and fork-lift levels, juniors, NT part day holiday, waiting and cooking apprentices), HB (Hospitality full timer day lengths, Saturday overtime, casual 12 hours, weekly overtime, rostered day off, split shift gaps, first aid, tools, motel and catering laundry, public holiday minimums, evening and night amounts, higher duties, overtime meal). Two checkers per slice, reading only the award text and pay guide. **All 57 agreed with each other and with the engine within 1 cent** on wages, overtime hours, top up hours, allowances and super. Locked in `oracle-scenarios.test.ts`.

**Checker doubts, all settled earlier:** the 6 and 3 hour day minimums read as rostering limits (house rule tops them up, never understates); waiters serving alcohol at adult rates ([2018] FWCFB 7263); public holiday overtime at 225% / 250%; tradesperson juniors.

**Code review (one agent, clause by clause), each finding checked by hand against the award text:**
- Fixed: the Restaurant 8 hour look back costed last week with this week's roster cycle position; last week is now a plain 38 hour week.
- Fixed: the 12 hour spread on a split day (Restaurant 15.1(g) with 23.1(a) and 10.13(b)(ii), Hospitality 15.1(c)(v), 15.2(e)): full and part time work past 12 hours from the day's first start is overtime. Only on days with two or more blocks (the limit is for split shifts).
- Fixed: higher duties pay the higher level's penalty percent where it depends on level (Restaurant casual Sunday 175% from Level 3).
- Fixed: completed apprentices get at least the standard rate (see Q8).
- Fixed: the public holiday minimum applies to any shift touching holiday time, part day holidays and shifts running into the holiday included (Restaurant 24.4(c), Hospitality 29.4(c)).
- Fixed: the 6 and 3 hour day minimums apply only to days with ordinary hours, and the top up is at the ordinary rate for the time, never overtime (house rule). A day that is all overtime gets no ordinary top up.
- Fixed: the rostered day off 4 hour minimum is per day, not per shift.
- Fixed: Restaurant split shift allowance needs a gap longer than the longest meal break (60 minutes).
- Left, overstates: flat amounts round a part hour up per shift rather than per day (two evening blocks on one day can pay one unit more); the rostered day off exception for a roster that began the day before; Hospitality higher duties exclusion for food and beverage grades 2 and 3.
- Left, needs inputs not yet stored: 4th year apprentice proficiency payments (Restaurant 18.4, Hospitality 19.3, 19.4, about $1.47 an hour when the employer certifies proficiency); Hospitality 152 hours in 4 weeks arrangement (a 21st day in the cycle is overtime).
---

## Roster rules (Ticket 7 push 4, 19 Dec 2026)

Warnings on the roster, never a cost. Built in `roster-rules.ts` from the award text fetched 19 Dec 2026 (Retail and Fast Food from awards.fairwork.gov.au, Restaurant and Hospitality from the push 3B copies). Rules the engine already costs and notes (Retail 16.6 rest breach, minimum shift lengths, Restaurant 23.2 eight hours after overtime, part time overtime) are not repeated.

| Rule | Award and clause | Who | Shown as |
|---|---|---|---|
| Meal break: more than 5 hours worked needs a 30 minute unpaid break, 10 hours or more needs two | Retail Table 3, 16.5(c) | everyone except shiftworkers (paid breaks, Note 2) | check |
| Meal break from 5 hours worked | Fast Food Table 2, 14.5(c); Restaurant Table 2 | everyone | check |
| Meal break past 6 hours worked | Hospitality Table 2, 16.5 | everyone | check |
| Under 18 more than 10 hours in a shift | Restaurant 13.3, Hospitality 13.3 | under 18 on the shift date | must fix |
| 10 hours between one day's finish and the next day's start, 8 on a roster changeover (under 8 must fix, 8 to 10 check) | Restaurant 15.1(e) (not casuals), Hospitality 15.5(e) (full and part time) | as stated | both |
| Part timer 2 days off each week | Restaurant 10.7(c), Hospitality 10.7(b) | part time | must fix |
| At most 6 days in a row | Retail 15.7(e) | everyone | must fix |
| Ordinary hours on at most 5 days a week, 6 in one week of a 2 week cycle when the other week has 4 or fewer | Retail 15.7(b), (c) | everyone | check |
| 2 days off in a row each week or 3 in a row per 2 weeks, unless varied at the employee's written request | Retail 15.7(d) | everyone | check |
| Regular Sunday workers: 3 days off in a row including a Saturday and Sunday per 4 weeks, unless varied at their written request | Retail 15.8 | worked 3 of the last 4 Sundays and this Sunday | check |
| More than 10 ordinary hours on more than 3 days in a row needs a 48 hour break after | Restaurant 15.1(c) (everyone); Hospitality 15.1(c)(iii), 15.2(c) (full and part time) | as stated | must fix |
| At most 8 days over 10 ordinary hours in 4 weeks | Restaurant 15.1(d); Hospitality 15.1(c)(iv), 15.2(d) | as above | must fix |
| At least 8 full days off in 4 weeks | Restaurant 15.1(f) | everyone | must fix |
| At least 8 full days off in 4 weeks, and at most 10 days in a row | Hospitality 15.1(b), (d)(i), (e)(i) | full time | check |

Readings (house rules, chosen to warn rather than miss):
- Worked hours (shift length less the unpaid break) stand in for "ordinary hours". A week is the store's roster week. "4 weeks" is this week and the 3 before it, the range the roster page already loads. A full day off is a day with no shift starting and none running into it from the night before.
- The Retail 15.7 and 15.8 rules cover casuals (settled 19 Dec 2026). The text says "an employee" with no exception. In the 2023 to 24 award review (AM2023/21) ABI and NSW Business Chamber, backed by Ai Group, asked the Commission to add "This clause applies to full time and part time employees" to both clauses (submission of 14 Feb 2024, fwc.gov.au/documents/sites/award-review-2023-24/am202321-sub-abi-anor-140224.pdf), which itself shows the clauses as written reach casuals. The award fetched 19 Dec 2026 has no such sentence, so the change was not made. Their argument that the old 2010 clause 28 was full time only ([2017] FWCFB 1001 at [1676]) concerns the old award. The "It does not apply to casual employees" line on the FWO award page belongs to annual leave (28.1), not to 15.7. If a later variation adds the exclusion, limit these checks to full and part time.
- Retail 15.7(c) and (d): the fortnight can be the week before or the week after. A week after with no shifts yet is not counted, so an unrostered week can't hide a problem.
- Retail 15.8 "regularly works Sundays" is read as at least 3 of the last 4 Sundays, and only flagged in a week they work Sunday.
- Hospitality full timers' arrangement (15.1(b)) is not stored, so only what holds for every arrangement is checked, as "check": at least 8 full days off in 4 weeks (each listed arrangement gives that: a 19 day month leaves 9, 4 or 5 day weeks leave 8 or more, (v) 4 off per 2 weeks, (vi) and (vii) 8 off per 4 weeks), and more than 10 days in a row (the 152 and 160 hour arrangements' cap, 15.1(d)(i), (e)(i)). The (v) fortnight arrangement can lawfully reach 20 days in a row across two fortnights, which is why both are checks, not must fix. Storing the arrangement would allow exact checks (a data shape decision for Ibrahim).
- Hospitality 25.3 (8 days off per 4 weeks) is for salaried hotel managers only, who are not costed. Not checked.
- Fast Food states no rest between shifts and no days off rules. Its 6th day rule is already costed as overtime.
- Not checked yet, needs data Eebra will have later: part timer availability (Restaurant and Hospitality 10.7(a), Ticket 7B), 7 days' notice of a roster change (push 5 publish), split shift spread of 12 hours (the roster holds one shift per person per day).

## Roster change notice (Ticket 7 push 5, 20 Dec 2026)

Two research agents read the four award texts independently (copies fetched 18 and 19 Dec 2026) and agreed on every point; full answers in `eebra-research/push5/out/notice-A.md` and `notice-B.md`. Checked by hand: Retail 15.9 and Hospitality 15.5, 15.6. Used by `changeNoticeRule` and `changesNeedingNotice` in `roster-lifecycle.ts`, shown when "Publish changes" is pressed. Warnings only, never a cost.

| Award | Full time | Part time | Casual |
|---|---|---|---|
| Retail MA000004 | 15.9(e): permanent change needs at least 7 days' written notice, 14 in total if they disagree. 15.9(d): with less, only by mutual agreement before they arrive for work, for unexpected operational requirements | 10.10(a): pattern changes on 7 days' written notice, 48 hours in an emergency (not defined). 10.6 Note 3: guaranteed hours and their days change only by written agreement. 10.10(b): not week to week or to avoid entitlements | as full time: 15.9 says "employees other than part-time employees" |
| Fast Food MA000003 | no notice rule | no notice period; the agreed pattern changes only by written agreement (10.5 to 10.7), unrecorded extra hours are overtime | no rule |
| Restaurant MA000119 | 15.3(d): 7 days' notice or mutual agreement, not stated to be written | same, plus only inside availability (10.7(a)) | none: 15.3(a) covers full and part time only |
| Hospitality MA000009 | 15.5(d), 15.6(a): 7 days' notice or mutual consent | same, plus availability (10.7(a)) | none: 15.5(a) covers full and part time, and 15.6(a) amends that roster |

Readings (house rules, chosen to warn rather than miss):
- A change under 7 days away is listed, except a Fast Food part timer's change, which is listed however far ahead. Past days are never listed.
- A person whose employment type is not set is read the strictest way (Retail full time, Fast Food part time, Restaurant and Hospitality covered).
- A store with no award gets a general "most awards need 7 days' notice" line.
- Every award's consultation clause (Retail 35, Fast Food 29, Restaurant 33, Hospitality 39) asks the employer to explain a change to a regular roster and consider the employee's views. It sets no notice period, so it is not shown.

Not built yet (need inputs Eebra doesn't have):
- Retail 15.9(g), (h): a one-off change for one week, not an emergency, that reverts the next week pays overtime for extra time worked because of it. Eebra can't tell one-off from permanent yet.
- Retail 15.9(i): a change made to avoid penalty rates is paid as if it hadn't happened.
- Restaurant 23.1 and Fast Food 20.2, 20.3: time outside rostered hours as overtime, against a published roster. Needs actual hours (Ticket 8).
- Restaurant and Hospitality: 2 weeks' notice of rostered days off where practicable (15.6(b)).

## Next

Push 2 (the engine and its audit gate) and push 3 (wages in the app) are done. Push 3B adds Restaurant and Hospitality: agree the data shapes with Ibrahim (store award choice, staff "serves alcohol", "trade qualified", junior office or casino grade, Hospitality full timer day length; engine data for flat amounts, casual Sunday by level, casual overtime without loading, split shift allowances, junior rounding per award, part time "roster is the agreement", 6 and 3 hour top ups), then build the data files and engine changes and rerun the full audit gate for each award.

## Personal leave on a rostered shift (sick calls, push 5 step 3)

Researched 20 Dec 2026 by two independent agents (`C:\Users\dr402\eebra-research\push5\out\sick-A.md` and `sick-B.md`, pages saved under `push5\web\`). Both agree on every point below. Sources: Fair Work Act 2009 compilation of 7 July 2026 (legislation.gov.au), Fair Work Ombudsman leave pages, ATO qualifying earnings page (updated 2 Sep 2026), and the four award texts. None of the four awards changes the NES: each says personal and compassionate leave are "provided for in the NES" (Retail 29, Fast Food 23, Restaurant and Hospitality likewise).

| Who | Sick | Caring for family | No show | Other |
| --- | --- | --- | --- | --- |
| Full and part time | Base rate x the shift's ordinary hours (s.99, s.16): no casual loading, penalties, allowances or overtime; junior or apprentice base where it applies. $0 when no leave is left. | Same, same balance (s.96). No balance: unpaid carer's leave (s.102), $0 | $0. Notice may come after the shift (s.107(2)(a)), so a later reason can turn it into sick or carer's leave | Compassionate leave: base rate (s.106), not from the sick balance. Family and domestic violence leave: full rate including penalties (s.106BA), and confidential (s.106C). Other unpaid leave: $0 |
| Casual | $0 (s.95) | $0 (unpaid carer's leave) | $0 | Compassionate $0. Family and domestic violence leave: full rate for rostered hours |

- Ordinary hours only: the Ombudsman's example leaves overtime hours unpaid. Minimum engagement top ups are not worked hours and are not paid on leave (no source says otherwise). Eebra takes the ordinary hours from costing the week as rostered.
- Part timers: Retail and Fast Food hours past the agreed pattern count only when agreed in writing (else overtime); Restaurant and Hospitality rostered hours count unless overtime. The engine's ordinary hours already follow this.
- Public holiday: s.98(1) (not s.89, which is annual leave). A full or part timer is not on personal leave on a public holiday and is paid holiday pay at the base rate for ordinary hours (s.116), even with no leave left. The Ombudsman says this holds only on a day they normally work; Eebra can't tell, so it costs it as paid (never understates). Part day holidays are not treated this way.
- Super: paid on paid sick, carer's, compassionate and family and domestic violence leave (ATO qualifying earnings; SGR 2009/2 withdrawn 1 July 2026 with Payday Super, the ATO page says OTE has not changed). All four awards also say super is paid "while the employee is on any paid leave".
- Eebra does not track leave balances, so the manager says whether the day is paid: on by default for sick and caring, off for other (tick for compassionate leave), never for a no show. Casuals are never paid.
- Known gap: family and domestic violence leave is paid at the full rate including penalties. Eebra does not offer it as a reason (it must be confidential); recorded as "Other, paid" it costs the base rate, which understates penalties.
- Whoever covers is paid normally on top, so a permanent's sick day costs that day twice.

## Clock times, rounding and early starts (kiosk clock in, Ticket 8)

Researched 24 Dec 2026 by two independent agents (`C:\Users\dr402\eebra-research\kiosk\A.md` and `B.md`, sources saved under `kiosk\srcA\` and `kiosk\srcB\`: the four award texts, Fair Work Act 2009, Fair Work Regulations 2009 compilation of 11 Dec 2026, Fair Work Ombudsman pages, Federal Court judgments). Both agree on every point below.

- No award clause on clocking or rounding. None of MA000004, MA000003, MA000119 or MA000009 says anything about recording or rounding start and finish times; their only rounding clauses are about money.
- No rounding down. The Ombudsman: hours "shouldn't be rounded down to pay the employee less than what they worked" (fairwork.gov.au/timepaid). Neither agent found a primary source accepting rounding that evens out over a pay period (UNCONFIRMED). So Eebra never rounds automatically; rounding in the employee's favour could only ever be an opt in store setting.
- Time the employer requires or accepts is work. The Ombudsman's examples include opening and closing the store, counting tills, meetings and training: told to arrive at 7:45 to open at 8:00 means paid from 7:45. Wilkinson v Wilson Security (No 3) [2024] (Federal Court): a direction to arrive 15 minutes early made those minutes working time, and letting the person leave early did not cancel the debt. SDA v ALDI [2022] FedCFamC2G 799: tasks done before the rostered start under an implied direction were paid work (judgment text not opened, law firm summaries only, UNCONFIRMED wording).
- Arriving early and doing no work: no primary source says it must be paid; the tests are "required", "asked" or "directed" (both agents' reading, not a quoted rule). So a manager may choose to pay from the rostered start only when the person was not asked to come early and did no work.
- Work outside the roster is often overtime, not ordinary time: Fast Food 20.2(b),(c) (full time) and 20.3(b),(c) (part time), Restaurant 23.1(a) (full time) and 10.13(b)(iii) (part time), Hospitality 10.13(b)(iii) (part time). Retail ties overtime to roster conditions and agreed hours, with no "before rostered start" wording. Casuals in all four get overtime only past the daily or weekly limits. Fast Food 10.6: without a record of an agreed change, a part timer's hours past their pattern are overtime. The wage engine must cost actual minutes this way (Ticket 8 push 4).
- Restaurant 20.2(c) and Hospitality 24.3(c), I.5.6: for staff on annualised wages the employer must record real start and finish times and unpaid breaks, confirmed by the employee each pay period or roster cycle (electronic confirmation allowed).
- Records (Act and Regulations, primary): keep 7 years (s 535(1)); no records the employer knows are false or misleading (s 535(4)); legible, in English, readily accessible to an inspector (reg 3.31); casuals and irregular part timers: hours worked each day (reg 3.33(2)); overtime: hours or start and finish times (reg 3.34); a record may be changed only to fix an error, with a note of what was wrong (reg 3.44(2) to (5)); employees and former employees may inspect and copy (reg 3.42); missing records shift the burden of proof to the employer (s 557C). Penalties up to 60 penalty units (600 for a serious contravention), five times for a company (s 539, s 546).

How Eebra applies it:
1. Save the real server times of every clock in, break and clock out, never rounded and never edited.
2. Pay from the real clock in and clock out by default.
3. An early start or late finish past the store's window (default 10 minutes) goes to the manager's inbox: "Sam clocked in 9 minutes early. Pay from 8:51 or from 9:00?". The inbox says pay from 9:00 is only right if Sam wasn't asked to come in early and did no work (opening up, till counts, handover all count as work).
4. The decision is a separate record (who, when, which choice), never edited. Changing one adds a new numbered answer with a reason beside it, and the latest counts. Wrong or missing times are fixed the same way (reg 3.44): a correction with who, when, why and the times before is added, and what the kiosk saved stays untouched (`@eebra/core/clock-corrections`).
5. Records are kept 7 years (see security backlog 25) and are exportable for the employee or an inspector (Ticket 10).

Clocked hours into the wage estimate (Ticket 8 part D, 24 Dec 2026, `@eebra/core/clock-pay`):
- Paid from the real clock times unless the manager chose the roster; to the minute in the person's favour.
- Breaks started on the kiosk since 24 Dec 2026 say which kind they are. A meal break is unpaid and a rest break is paid, whatever their length. A rest break of 30 minutes or more is still paid in full and shown to the manager on the Clock times page, since the clock never cuts pay by itself.
- Older clocked breaks with no kind: under 30 minutes are paid (rest breaks are paid: 10 minutes, 20 under Restaurant and Hospitality; every award's unpaid meal break is at least 30 minutes). A short meal break taken unpaid is therefore costed as paid, which may overstate.
- An approved clock in with no rostered shift is all outside the roster, so overtime wherever the award pays work outside the roster as overtime (above); ordinary for casuals and Retail.
- Records of one rostered shift more than an hour apart (the longest meal break any award allows) are separate shifts, so minimum engagement, split shift and separate block overtime rules see them.
- A forgotten clock out whose finish a manager set counts as a worked part of the shift, so clocking back in on the same shift never adds the rostered hours again (27 Dec 2026).
- Known gaps, not costed yet: being sent home early; a clock in just before midnight for a shift starting after it loses the outside roster overtime for those minutes (flagged on the page); the night the clocks go back the engine reads local times, so a shift ending in the repeated hour may be out by an hour (flagged on the page).

## Late or missed meal breaks (24 Dec 2026)

Researched by two independent agents (`C:\Users\dr402\eebra-research\meal-breaks\A.md` and `B.md`), who agree, from the award text saved under `push3b\src\` (Restaurant and Hospitality, amendments to 1 July 2026) and `push4\src\` (Retail and Fast Food, to 1 December 2026). Built as `mealBreaks` on a shift in `week-cost.ts`. A roster never passes it, so roster estimates are unchanged.

| Award | Extra | From | Until |
|---|---|---|---|
| Restaurant 16.5 | 50% of the ordinary hourly rate | the rostered break time, or the time agreed under 16.4 | the break is allowed or the shift ends |
| Restaurant 16.6 | same | no rostered time: 6 hours after starting work, 6.5 with a 16.4 agreement | same |
| Hospitality 16.5, 16.6 | same | 6 hours after starting work, on a shift of more than 6 hours, whatever time was rostered | same |
| Retail 16, Fast Food 14 | none | | |

Readings:
- **Rate.** The plain hourly rate the person is paid: junior, apprentice, higher duties for the time that pays it, and the Hospitality all purpose fork-lift allowance. No casual loading: Hospitality defines "ordinary hourly rate" and pays the loading "in addition to" it (11.1); Restaurant never defines the term, and is read the same way (medium; the other reading, 62.5% for casuals, was not taken).
- **Added, never multiplied.** On top of penalties and public holidays (Restaurant 24.3(b), Hospitality 29.3(c) and the Mary example, $30.00 on a Sunday plus $10.00). Restaurant 24.3(b) names 16.6 only, but 16.5 also says "extra", so both are added. On overtime no clause says so in words; it runs "until the shift ends" with no exception, so it is added.
- **Elapsed time.** "6 hours after starting work" is real time since the start. Paid rest breaks, short breaks and a daylight saving change are counted as they really passed. Neither award stops the count for a paid rest break. By the minute: no rounding rule is given, unlike the late night amounts ("per hour or part of an hour").
- **Under 30 minutes** is not the meal break (Table 2: "at least 30 minutes", "no less than 30 minutes"), so the extra keeps running through it.
- **Too early.** A break before the table's window opens (Restaurant "after the first hour of work", Hospitality "after the first 2 hours of work") does not count: Hospitality 16.6 asks for a break "in accordance with clause 16.2". 16.5 is looser, so $0 is arguable. Both checkers chose to pay (never underpays).
- **Rostered outside the window (Restaurant).** Rostered past 6 hours with no 16.4 agreement: due at 6 hours (past 6.5 with one: at 6.5). Read strictly neither 16.5 nor 16.6 pays, so this is the reading that never underpays. A rostered time in the first hour counts as no rostered time.
- **Short shifts.** Restaurant 16.5 has no minimum length, so someone sent home after 4 hours whose rostered break had passed is paid from that time (Table 2 only gives a break from 5 hours; both checkers paid). Hospitality needs more than 6 hours worked, unpaid breaks not counted.
- **Two blocks in a day.** A gap up to 60 minutes is a break inside one shift: from 30 minutes it is the meal break, shorter it is not and the extra runs through it. A longer gap starts a new shift with its own 6 hours. The awards don't say; this matches how the engine already tells a break from a split.
- **"Does not allow."** The extra is for a break the employer did not allow. A clock can't show that, so it is paid unless a manager records that the break was offered and freely declined (`offeredAndDeclined`). In the app that is the "No meal break" question in the inbox: they had one (the break is added to the times), it wasn't given, or they chose not to take it (reason needed). The extra is counted until someone answers.
- **Topped up minimum hours** are not worked and never earn it.
- **Super.** The award text cannot answer it. Counted on minutes that are not overtime, like a penalty rate, not on overtime minutes. Not checked with the ATO.

**Audit gate.** 40 scenarios (`oracle-meal-break-scenarios.ts`): MR1 to MR21 (Restaurant, with one Fast Food and one Retail check) and MH1 to MH19 (Hospitality), each hand costed by two agents that never saw the code (`meal-breaks\audit\`). They agreed on 39, and the engine is within 3 cents on wages, allowances, the extra and super, with minutes exact. MH18 (an unpaid 15 minute gap between blocks) split 165 against 180 minutes; the higher is used. Without the new input the engine gave identical results to the version before it on 20,150 weeks (every earlier audit scenario and 20,000 random ones across the four awards). The clause by clause code review was done by the builder, not by a separate agent.

Known gaps:
- The annualised wage clauses (Restaurant 20.1(a), Hospitality 24.2(a)) and the Hospitality loaded rate do not absorb clause 16, so those staff may be owed the extra too. Eebra does not cost them at all.
- A shift running on from last week's final record is counted from its own start.

## Working through an unpaid break (26 Dec 2026)

Researched by two independent agents from the saved award texts. Example: rostered 9:00 to 17:00 with 30 minutes unpaid (7.5 paid hours), worked straight through, finished 17:00.

| Who | The 30 minutes | Clauses | How sure |
|---|---|---|---|
| Retail and Fast Food part time | Overtime, unless agreed in writing before the shift ended | Retail 10.8, 10.6; Fast Food 10.9, 10.6 | High |
| Restaurant and Hospitality part time | Overtime, "in excess of the employee's rostered hours" | 10.13(b)(iii) in both | Medium to high |
| Full time, all four | Overtime. Certain once past 38 hours or the daily limit, the careful choice below that | Retail Table 10 (i), 21.2(b); Fast Food 20.2; Restaurant 23.1(a); Hospitality 28.2(a), 15.1 | Medium |
| Casual, all four | Ordinary, unless past the daily or weekly limit | Retail Table 10; Fast Food 20.4; Restaurant 11.5; Hospitality 11.4 | High |

How Eebra applies it (`workedBreak` on a shift in `week-cost.ts`, the `workedThroughBreak` trigger in the award data):
- **How much.** Only the break time worked, and only what took the shift past its rostered paid hours. Starting late or leaving early uses it up. Time outside the rostered times that is already overtime (outside the roster, the span or the 12 hour spread) is never counted twice.
- **Retail full time past the finish** stays as it was: not overtime for that reason alone (the Federal Court declaration reported on [2026] FCA 1893). So a day with a worked break and a late finish has only the break as overtime.
- **Retail and Fast Food part time** come from the agreed hours, as before. If the agreed day is longer than the roster, the time up to the agreed hours is ordinary.
- **A few minutes.** No award gives a grace period, so every whole minute counts. Seconds do not: a break is rounded up to the minute here, so 29 minutes 40 seconds is a full 30. The store's early and late window only decides whether Clock times highlights it.
- **Which minutes.** The last ones worked ("in excess of"). It only changes the money when the rate changes during the shift.
- **With the 50% missed break extra.** Both are paid. The extra is on the plain rate and added, never multiplied. No clause says so for overtime in words.
- **Not a worked break:** a rest break of 30 minutes or more (probably the wrong button), and time clocked out between two records of one shift.
- **Hospitality full time below their agreed day** (rostered 6.5 hours, worked 7, agreed day 7.6): 28.2(a) read strictly makes it ordinary. Both cost checkers gave both answers. Eebra pays the higher.
- **Restaurant public holiday.** Table 7 prints no overtime rate for one and points to 24.1, so the time gets 225%.
- **Restaurant 23.2(c).** The overtime sits at the end of the shift, so a next start within 8 hours is all overtime. Read strictly, a break worked mid shift need not trigger that. Never underpays.
- **Guaranteed hours.** This overtime never counts toward a full timer's 38 or a part timer's guaranteed hours. Other part timer overtime can: see "Agreed hours paid as overtime".
- Shiftworkers' breaks are paid already, so nothing changes for them.
- **The nights the clocks change (gap closed 27 Dec 2026).** Rostered paid hours are real hours, the same as worked hours: 10pm to 6am with 30 minutes unpaid is 6.5 hours in October and 8.5 in April. No award mentions daylight saving. Eight shifts (CC1 to CC8 in `clock-pay.test.ts`) were each hand costed by two agents that never saw the code. All three agree on seven. On CC5 (Restaurant full time, break worked, left 30 minutes early, so exactly the rostered hours) one agent gave no overtime, as Eebra does, and the other half an hour ($6.99 more) because 23.1(a) looks at when the work is done; it also gave ours as a fair reading. Kept as "leaving early uses it up" above, the rule for every other night. CC6 is checked with an agreed day of 8.5 hours; on the usual 7.6 Eebra counts more overtime.
- **Starting or finishing between 2am and 3am when the clocks go back.** The engine only sees clock readings, so it takes the middle of the hour that happens twice, and the pay can be up to half an hour out (flagged on the page). What decides overtime (worked breaks, agreed hours) is measured from the real times, so it is right.
- **Agreed hours on those nights.** A part timer's standing shift is still read off the clock face, so the extra April hour is overtime unless agreed in writing. That never underpays. The Roster shows clock face hours; the cost uses real ones.

**Audit gate.** 25 scenarios (`oracle-worked-break-scenarios.ts`, WR, WF, WS and WH) each hand costed by two agents that never saw the code (`worked-through-break\audit\`). They agreed on all 25, and the engine is within 3 cents on wages, the extra and super, with hours exact. Without the new input nothing changes, and every earlier audit figure still holds.

## Planned break times (27 Dec 2026)

A shift can say when its breaks are planned. The planned time is a reminder and never changes pay: the clocked breaks decide.

- **Restaurant 16.5.** When the employer doesn't allow the unpaid meal break at its rostered time, 50% extra can be owed from that time until the break starts. Eebra counts it from 6 hours after the start, not from an earlier planned time, so a planned break that was refused can owe more than Eebra shows. The kiosk can't tell a refused break from one the person chose to take later. Hospitality counts from 6 hours whatever time was rostered, so nothing differs there.
- A planned meal break under 30 minutes doesn't count as the meal break an award asks for, but it is still unpaid.

## Agreed hours paid as overtime (29 Dec 2026)

The question: a full or part timer is short of their 38, agreed or guaranteed hours. Does an hour they worked that was paid as overtime fill the gap, or is it owed again at the plain rate? Until this date Eebra never counted overtime, so a part timer's agreed hours could be paid twice. Two agents answered from the award text without seeing the code or each other, and agreed. Neither found a decision that settles it.

- **Part timer, inside the hours agreed for that day** (a 6th day, or past the span): **counts, not owed again.** Those hours were provided, worked and paid (Retail 10.5 and 10.8, Fast Food 10.3 and 10.9). High.
- **Part timer in Retail or Fast Food, past the day's agreed hours or on a day not agreed**: does not make up for an agreed day that was not rostered. That day is still owed, because the hours are agreed for particular days. Medium to high.
- **Restaurant and Hospitality part timer, past the daily maximum**: **counts.** The guarantee is of "hours of work ... provided and paid" (10.4(a)), not of ordinary hours. Medium. A whole shift that is overtime because of a short rest (Restaurant 23.2(c)) follows the same reasoning. A rostered day off doesn't count (our choice, never understates).
- **Overtime outside the rostered start and finish, and a worked break paid as overtime, never count** (our choice, never understates). A Fast Food part timer who starts an hour early and leaves an hour early is still owed the last hour. In Retail that early hour is ordinary time, so nothing is owed.
- **Topped up hours** (the shortest shift, and Fast Food's 4 hour Sunday) are paid, so they count. In Retail and Fast Food a day's ordinary, topped up and overtime hours together never fill more than that day's agreed hours, so a day not agreed fills nothing. In Restaurant and Hospitality they fill the weekly guarantee on any day but a rostered day off.
- **Sick on such a day.** A part timer is paid leave at the plain rate for agreed or guaranteed hours that would have been overtime, but only as many as the week's other hours leave missing. Any other overtime is still not paid on leave. Before this date the double count happened to cover it.
- **Full timer**: overtime does **not** count. Nothing changed for full timers. Clause 9 engages them for 38 ordinary hours. Medium, and it never understates.

**Audit gate.** 12 weeks (`oracle-guaranteed-hours-scenarios.ts`, G1 to G12), each costed by two agents that never saw the code. They agreed on all 12. The engine now matches all 12 with hours exact and dollars within 3 cents; before the change it was too high on G1, G2, G5, G11 and G12.
