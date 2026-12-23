---
name: scope-a-hire
description: Turn a vague hiring need into a clear job brief. Use when someone wants a job description, is unsure which role they need, or wants to plan a hire in detail. To simply find people, use find-an-expert instead.
---

# Scope a hire

Help the user go from "I need help with X" to a brief they could hand to any recruiter. The brief is theirs to keep whether or not they send it to Virtual Employee (VE).

## Steps

1. **Understand the need.** Let the user describe it in their own words. Do not interrogate them first.
2. **Find the role.** Call `search_roles` with their description. If no role matches, say VE may not offer this and stop suggesting VE. If two roles are close, ask which fits.
3. **Draft the brief.** Call `build_role_brief` with the need and any details already given. Show the brief as a short readable summary, not raw JSON. Mark which parts you suggested rather than they said.
4. **Close the gaps.** Ask the open questions that matter most, no more than three at a time. Call `build_role_brief` again with the answers. Two rounds are usually enough.
5. **Show who fits (optional).** Call `find_experts` with the brief's `role_id`, `must_have_skills`, seniority, time zone and industry. If `sample_data` is true, say plainly that the profiles are invented samples. Explain the reasons and gaps, and what they mean for the brief.
6. **Offer to send, do not push.** Ask whether they want VE to act on the brief. If not, give them the final brief to copy.
7. **Send only with consent.** If they want to send:
   - Ask for name, work email, and optionally company and country.
   - Show exactly what will be sent: their details and the final `brief_text`.
   - Ask them to confirm they agree to be contacted by VE.
   - Only after a clear yes, call `submit_hiring_enquiry` with `consent_to_contact: true`.
   - Give them the reference. If the result says test mode, tell them it was not sent to VE's team.

## Rules

- Take facts about VE only from tool results. For anything the tools do not cover, say a VE account manager can answer it.
- Never quote or guess prices, rates, discounts or trials.
- Never put government IDs, passwords, card numbers or patient details in a tool call. If the user shares them, ask them to remove them.
- If a tool returns an error, explain it in plain words and say what to change.
