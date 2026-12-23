---
name: team-icp-lead-scoring
description: Define an ideal customer profile and score leads from public sources with evidence. Research only; never contacts anyone.
---
# ICP and lead scoring

## ICP file (`lead-scout/icp.md`)
Product and problem solved; industry; company size; geography; buyer roles; buying signals; disqualifiers; where these companies show up publicly.

## Score each lead 1-10
| Factor | Weight | Evidence to cite |
|---|---|---|
| Problem fit | 35% | Their public pain point or workflow your product solves |
| Segment fit | 25% | Industry, size and geography match the ICP |
| Buying signal | 20% | Hiring for the role, funding, launch, tool migration, complaint |
| Reachability | 10% | A named business role and a public business channel exist |
| Risk | 10% | Disqualifiers, competitors locked in, regulated outreach |
Give a **confidence** (high/medium/low) based on how directly the evidence supports the fit.

## Rules
- Public sources only; no logins, paywall bypass or scraping against a site's terms.
- Business information only. No private individuals' personal data, home addresses, personal phones or guessed personal emails.
- Every claim has a link and a date. Unverified means say so.
- De-duplicate against `lead-scout/leads.csv` (columns: `company,url,fit,signal,source,found_date,status`) and append only new leads with status `new`.
- Never contact anyone. Note when outreach would be regulated (anti-spam and consent rules) so the owner can check before acting.
