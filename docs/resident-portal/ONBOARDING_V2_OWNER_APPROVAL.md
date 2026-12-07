# Onboarding V2: exact wording for the owner's formal approval

Nothing below is approved until the hostel owner signs it. The policy directions already given (resident photographs compulsory for Nalanda Girls PG, with the hostel policy staying configurable as OFF, OPTIONAL or REQUIRED for other organizations, removal normally within 30 days after checkout, encrypted backups kept at most seven days, staff-assisted admission of minors where hostel policy permits, guardian consent recorded by management) are **not** approval of this wording. If any sentence is changed, the version below changes and the text in the code must be changed to match before release.

- Version shown to residents and recorded when they accept: `2026-12-13` (`apps/resident/src/features/registration/content.ts`, `apps/api/src/resident-self/onboarding.rules.ts`).
- This document is generated from the code, word for word. Anyone can compare section A with `ONBOARDING_PRIVACY_NOTICE_REQUIRED`, section A2 with `ONBOARDING_PRIVACY_NOTICE` and section B with `ONBOARDING_HOSTEL_RULES`.
- The notice shown to a resident follows their hostel's photograph policy: `REQUIRED` shows section A (Nalanda Girls PG); `OPTIONAL` or `OFF` shows the earlier notice (section A2). Setting Nalanda's policy to `REQUIRED` is a separate production step and has not been done.

## A. Privacy notice shown on the last onboarding screen at Nalanda Girls PG (photograph required)

1. The hostel collects these details to manage your stay and billing, and to contact you or someone you name when needed.
2. We keep your name, phone number, email, date of birth, permanent address, study or work details, and the guardian and emergency contacts you give. We never ask for Aadhaar or other ID here, and we do not collect medical or biometric information.
3. Your hostel requires a photograph. It is used only so hostel staff can recognise you. It is resized and stripped of location data, and it is not used for face recognition or any other analysis. If the photograph cannot be saved when you register, you can finish without it and the hostel will ask you for it later.
4. Only you, the hostel owner and authorised staff can see your photograph. Other residents never can. It is stored privately and is not available through any public link.
5. The hostel’s policy is to remove your photograph when it is no longer needed, normally within 30 days after you check out, unless the hostel must keep it for a documented legal or regulatory reason. Until then you can replace it yourself in the portal. Because your hostel requires one, you cannot remove it yourself; ask the hostel if you want it removed. Removing it deletes the stored image. If the hostel keeps a backup copy of photographs, a removed photograph leaves the backup within 7 days.
6. If you are under 18, your photograph is stored only after the hostel has recorded the consent of your parent or guardian. You cannot give that consent yourself in the portal, and the hostel may check it with your guardian. Until that consent is recorded you can finish registering without a photograph.
7. Your details are not sold or used for advertising. To see, correct or delete your details, ask the hostel. Records the hostel must keep, such as payments, may be retained.

## A2. Notice where the hostel policy is OPTIONAL or OFF (other organizations; not part of Nalanda's approval)

Sentences 1, 2, 4 and 7 are identical to section A. The sentences that differ are:

- Optional, sentence 3: Your photograph is optional unless your hostel says it needs one. It is used only so hostel staff can recognise you. It is resized and stripped of location data, and it is not used for face recognition or any other analysis.
- Optional, sentence 5: The hostel’s policy is to remove your photograph when it is no longer needed, normally within 30 days after you check out, unless the hostel must keep it for a documented legal or regulatory reason. Until then you can replace or remove it yourself in the portal, unless your hostel requires one, or ask the hostel to remove it. Removing it deletes the stored image. If the hostel keeps a backup copy of photographs, a removed photograph leaves the backup within 7 days.
- Optional, sentence 6: If you are under 18, your photograph is stored only after the hostel has recorded the consent of your parent or guardian. You cannot give that consent yourself in the portal, and the hostel may check it with your guardian.

## B. Hostel rules shown on the same screen: the ONE changed rule

The seven rules the owner approved on 3 December 2026 (`HOSTEL_RULES`, version `2026-12-03`) stay exactly as they are for applicants on the registration form, which still refuses anyone under 18. Onboarding V2 shows the same seven rules with **rule 1 only** replaced.

**Approved rule 1 (unchanged on the registration form):**

> You must be 18 or older.

**Proposed rule 1 for the onboarding screen:**

> You can register yourself if you are 18 or older. A resident under 18 can stay only where the hostel allows it and the hostel has recorded the consent of a parent or guardian.

Rules 2 to 7 are identical to the approved ones:

2. Give true details and tell the hostel when your phone number, address or guardian contact changes.
3. Registering does not reserve a room. Your stay starts only after the hostel approves it.
4. Rent, deposit and due dates are what the hostel confirms to you when it approves your stay.
5. Follow the hostel timings, visitor and safety rules explained to you at joining.
6. Look after hostel property. Damage may be charged to you.
7. Tell the hostel in advance before you leave.

## C. What each sentence relies on (so the owner knows what the hostel is promising)

| Promise                                                                                                                                      | What makes it true                                                                                                                                                                                      | What the hostel must do                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only you, the owner and authorised staff see the photograph; no public link                                                                  | The API serves it only to the signed-in resident or an authorised staff member of the same hostel; the bucket is private. Tested, including cross-hostel access.                                        | Keep staff accounts limited to people who need them.                                                                                                                                                                                                                                  |
| Removed normally within 30 days after checkout                                                                                               | **A staff action, not automatic.** `scripts/ops/photo-retention-report.ts` lists photographs past the period; staff press "Remove photograph".                                                          | Run the report on a routine (weekly is suggested) and act on it. If this is not done the sentence is untrue.                                                                                                                                                                          |
| You can replace it yourself; you cannot remove it yourself; or ask the hostel to remove it                                                   | Portal (tested): removal by the resident is refused when the policy is REQUIRED; staff "Remove photograph" action works under any policy.                                                               | Act on removal requests promptly.                                                                                                                                                                                                                                                     |
| Required, but you can finish without a photograph if you are under 18 with consent not yet recorded, or if photograph storage is unreachable | Enforced by the server when the resident finishes: it does not demand a photograph in those two cases (the storage check is a single read with a 4-second limit). Tested.                               | Follow up with every resident who finished without a photograph. The resident sees "Your hostel needs a photo of you" on the dashboard and adds it from Profile; the owner portal shows "Photo missing" in the resident list and profile. Staff cannot upload on a resident's behalf. |
| A removed photograph leaves backups within 7 days                                                                                            | Only once photograph backups exist: each snapshot is deleted by the first run after 6 days (at most 7 with a daily run) and the backup bucket also expires objects at 7 days. **No backup exists yet.** | Do not enable the backup schedule without alerting on a missed run (a missed run lengthens retention).                                                                                                                                                                                |
| Under 18: photograph stored only after the hostel has recorded the guardian's consent                                                        | Enforced by the server: an upload is refused and nothing is stored until a staff member records it. Tested.                                                                                             | Record consent only against a signed document the hostel actually holds.                                                                                                                                                                                                              |
| Not sold or used for advertising; ask the hostel to see, correct or delete                                                                   | A statement of the hostel's practice.                                                                                                                                                                   | Honour such requests.                                                                                                                                                                                                                                                                 |

## D. Decisions needed from the owner

1. Approve or amend each numbered sentence in A (Nalanda Girls PG, photograph required).
2. Approve or amend the proposed rule 1 in B. If rejected, say how a resident under 18 is to be described on the onboarding screen; until then the screen would contradict staff-assisted admission of minors.
3. Confirm the hostel's policy on admitting residents under 18, and that signed guardian consent is kept on file.
4. Confirm who will run the retention report and how often.
5. Confirm the photograph is compulsory for Nalanda Girls PG, with exactly two exceptions: a resident under 18 until management records guardian consent, and a time when photograph storage cannot be reached. Confirm who will follow up residents who finish without a photograph, and note that the resident adds a missing photograph from Profile (prompted on the dashboard), that the hostel sees "Photo missing" in the owner portal, that there is no management waiver, and that staff cannot upload a photograph on a resident's behalf.

Approved by (name and signature): (blank until signed). Date: (blank until signed). Version approved: `2026-12-13`.
