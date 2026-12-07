# Onboarding V2: exact wording for the owner's formal approval

Nothing below is approved until the hostel owner signs it. The policy directions already given (optional photographs by default, removal normally within 30 days after checkout, encrypted backups kept at most seven days, staff-assisted admission of minors where hostel policy permits, guardian consent recorded by management) are **not** approval of this wording. If any sentence is changed, the version below changes and the text in the code must be changed to match before release.

- Version shown to residents and recorded when they accept: `2026-12-12` (`apps/resident/src/features/registration/content.ts`, `apps/api/src/resident-self/onboarding.rules.ts`).
- This document is generated from the code, word for word. Anyone can compare it with `ONBOARDING_PRIVACY_NOTICE` and `ONBOARDING_HOSTEL_RULES`.

## A. Privacy notice shown on the last onboarding screen

1. The hostel collects these details to manage your stay and billing, and to contact you or someone you name when needed.
2. We keep your name, phone number, email, date of birth, permanent address, study or work details, and the guardian and emergency contacts you give. We never ask for Aadhaar or other ID here, and we do not collect medical or biometric information.
3. Your photograph is optional unless your hostel says it needs one. It is used only so hostel staff can recognise you. It is resized and stripped of location data, and it is not used for face recognition or any other analysis.
4. Only you, the hostel owner and authorised staff can see your photograph. Other residents never can. It is stored privately and is not available through any public link.
5. The hostel’s policy is to remove your photograph when it is no longer needed, normally within 30 days after you check out, unless the hostel must keep it for a documented legal or regulatory reason. Until then you can replace or remove it yourself in the portal, unless your hostel requires one, or ask the hostel to remove it. Removing it deletes the stored image. If the hostel keeps a backup copy of photographs, a removed photograph leaves the backup within 7 days.
6. If you are under 18, your photograph is stored only after the hostel has recorded the consent of your parent or guardian. You cannot give that consent yourself in the portal, and the hostel may check it with your guardian.
7. Your details are not sold or used for advertising. To see, correct or delete your details, ask the hostel. Records the hostel must keep, such as payments, may be retained.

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

| Promise                                                                               | What makes it true                                                                                                                                                                                      | What the hostel must do                                                                                      |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Only you, the owner and authorised staff see the photograph; no public link           | The API serves it only to the signed-in resident or an authorised staff member of the same hostel; the bucket is private. Tested, including cross-hostel access.                                        | Keep staff accounts limited to people who need them.                                                         |
| Removed normally within 30 days after checkout                                        | **A staff action, not automatic.** `scripts/ops/photo-retention-report.ts` lists photographs past the period; staff press "Remove photograph".                                                          | Run the report on a routine (weekly is suggested) and act on it. If this is not done the sentence is untrue. |
| You can replace or remove it yourself; or ask the hostel                              | Portal (tested); staff "Remove photograph" action.                                                                                                                                                      | Act on removal requests promptly.                                                                            |
| A removed photograph leaves backups within 7 days                                     | Only once photograph backups exist: each snapshot is deleted by the first run after 6 days (at most 7 with a daily run) and the backup bucket also expires objects at 7 days. **No backup exists yet.** | Do not enable the backup schedule without alerting on a missed run (a missed run lengthens retention).       |
| Under 18: photograph stored only after the hostel has recorded the guardian's consent | Enforced by the server: an upload is refused and nothing is stored until a staff member records it. Tested.                                                                                             | Record consent only against a signed document the hostel actually holds.                                     |
| Not sold or used for advertising; ask the hostel to see, correct or delete            | A statement of the hostel's practice.                                                                                                                                                                   | Honour such requests.                                                                                        |

## D. Decisions needed from the owner

1. Approve or amend each numbered sentence in A.
2. Approve or amend the proposed rule 1 in B. If rejected, say how a resident under 18 is to be described on the onboarding screen; until then the screen would contradict staff-assisted admission of minors.
3. Confirm the hostel's policy on admitting residents under 18, and that signed guardian consent is kept on file.
4. Confirm who will run the retention report and how often.

Approved by: ****\*\*****\_\_****\*\***** Date: \***\*\_\_\_\_\*\*** Version approved: `{re.search(r"ONBOARDING_NOTICE_VERSION = '(.*?)'",src).group(1)}`
