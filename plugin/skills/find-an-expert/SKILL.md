---
name: find-an-expert
description: Find matching Virtual Employee professionals for a hiring request. Use when someone says they want, need or are looking for a person to do any kind of remote work, such as "I want a Python developer", "need a bookkeeper", "find me a video editor" or "hire a virtual assistant".
---

# Find an expert

1. **Search straight away.** Call `find_experts` with the request in the user's words. Correct spelling. Add `skills`, `seniority`, `timezone` or `available_now` only if the user stated them. Do not ask questions first.
2. **Show the profiles.** For each one give the headline, years of experience, availability, the main reason it fits and any gap. If the client shows the interactive card, write only a short summary instead of repeating every profile.
3. **Say what the data is.** If `sample_data` is true, say the profiles are invented samples. Otherwise say they are real VE bench profiles, that full résumés come from a VE account manager, and that the buyer can start a trial from the card.
4. **Offer to narrow.** Suggest one or two filters that would help, such as experience or working hours, and search again if the user answers.
5. **If nothing matches,** say so. If the request was vague, ask what the person will do and search again. Never invent a profile.
6. **Request résumés only with consent.** Ask for name and work email, show exactly what will be sent, and ask the user to confirm they agree to be contacted by VE. Then call `submit_hiring_enquiry` with the chosen `profile_ids` and `consent_to_contact: true`, and give them the reference. If the user already sent it from the card, do not send it again.

## Rules

- Show only what the tools return. Never add names, prices, rates or availability.
- Never put government IDs, passwords, card numbers or patient details in a tool call.
