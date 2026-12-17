# Award pay guide, rules and public holiday sources

Where every number and rule the engine uses comes from. Push 2 of ticket 7 turns the figures below into typed data.

Rates and rules in this file are the current (01 December 2026) version. The engine must support any number of effective dates: 2026 had two rate changes (01 July and 01 December), not one. We do not backfill older rates; Eebra only ever costs forward-looking rosters.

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

---

## Next

Push 2 (the engine and its audit gate) is done. Push 3 puts wages in the app: award and state on the store, classification as a pick list, the staff fields the engine reads (start date, shiftworker, apprentice, school student, person allowances, per day agreed hours), then cost per shift, person, day and week on the roster. Rerun the audit gate before any later push that changes wage maths.
