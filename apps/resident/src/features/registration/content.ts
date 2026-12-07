/** Approved by the hostel owner on 3 December 2026. Changing this text means bumping RULES_VERSION in the API too. */
export const RULES_VERSION = '2026-12-03';

export const HOSTEL_RULES = [
  'You must be 18 or older.',
  'Give true details and tell the hostel when your phone number, address or guardian contact changes.',
  'Registering does not reserve a room. Your stay starts only after the hostel approves it.',
  'Rent, deposit and due dates are what the hostel confirms to you when it approves your stay.',
  'Follow the hostel timings, visitor and safety rules explained to you at joining.',
  'Look after hostel property. Damage may be charged to you.',
  'Tell the hostel in advance before you leave.',
];

/**
 * Notice shown on the last onboarding screen. It is separate from the applicant registration notice above because it
 * covers more (address, contacts and a photograph, which is optional or required depending on the hostel). Changing this text means bumping ONBOARDING_NOTICE_VERSION in
 * the API too. DRAFT: the hostel owner must approve this wording before release.
 */
export const ONBOARDING_NOTICE_VERSION = '2026-12-13';

/**
 * PROPOSED rules for the onboarding screen, pending the hostel owner's approval. They are the owner-approved rules above with
 * one change: rule 1. The applicant registration form refuses anyone under 18 and keeps the approved wording. A resident under
 * 18 can only be admitted by hostel staff, so telling them "You must be 18 or older" on the onboarding screen contradicts that.
 */
export const ONBOARDING_HOSTEL_RULES = [
  'You can register yourself if you are 18 or older. A resident under 18 can stay only where the hostel allows it and the hostel has recorded the consent of a parent or guardian.',
  ...HOSTEL_RULES.slice(1),
];

export const ONBOARDING_PRIVACY_NOTICE = [
  'The hostel collects these details to manage your stay and billing, and to contact you or someone you name when needed.',
  'We keep your name, phone number, email, date of birth, permanent address, study or work details, and the guardian and emergency contacts you give. We never ask for Aadhaar or other ID here, and we do not collect medical or biometric information.',
  'Your photograph is optional unless your hostel says it needs one. It is used only so hostel staff can recognise you. It is resized and stripped of location data, and it is not used for face recognition or any other analysis.',
  'Only you, the hostel owner and authorised staff can see your photograph. Other residents never can. It is stored privately and is not available through any public link.',
  'The hostel’s policy is to remove your photograph when it is no longer needed, normally within 30 days after you check out, unless the hostel must keep it for a documented legal or regulatory reason. Until then you can replace or remove it yourself in the portal, unless your hostel requires one, or ask the hostel to remove it. Removing it deletes the stored image. If the hostel keeps a backup copy of photographs, a removed photograph leaves the backup within 7 days.',
  'If you are under 18, your photograph is stored only after the hostel has recorded the consent of your parent or guardian. You cannot give that consent yourself in the portal, and the hostel may check it with your guardian.',
  'Your details are not sold or used for advertising. To see, correct or delete your details, ask the hostel. Records the hostel must keep, such as payments, may be retained.',
];

/**
 * The same notice for a hostel whose policy is REQUIRED (Nalanda Girls PG). Only sentences 3, 5 and 6 differ from
 * ONBOARDING_PRIVACY_NOTICE; the owner-approved text is in docs/resident-portal/ONBOARDING_V2_OWNER_APPROVAL.md.
 */
export const ONBOARDING_PRIVACY_NOTICE_REQUIRED = [
  ONBOARDING_PRIVACY_NOTICE[0]!,
  ONBOARDING_PRIVACY_NOTICE[1]!,
  'Your hostel requires a photograph. It is used only so hostel staff can recognise you. It is resized and stripped of location data, and it is not used for face recognition or any other analysis. If the photograph cannot be saved when you register, you can finish without it and the hostel will ask you for it later.',
  ONBOARDING_PRIVACY_NOTICE[3]!,
  'The hostel’s policy is to remove your photograph when it is no longer needed, normally within 30 days after you check out, unless the hostel must keep it for a documented legal or regulatory reason. Until then you can replace it yourself in the portal. Because your hostel requires one, you cannot remove it yourself; ask the hostel if you want it removed. Removing it deletes the stored image. If the hostel keeps a backup copy of photographs, a removed photograph leaves the backup within 7 days.',
  'If you are under 18, your photograph is stored only after the hostel has recorded the consent of your parent or guardian. You cannot give that consent yourself in the portal, and the hostel may check it with your guardian. Until that consent is recorded you can finish registering without a photograph.',
  ONBOARDING_PRIVACY_NOTICE[6]!,
];

export const PRIVACY_NOTICE = [
  'The hostel collects these details to review your application, manage your stay and billing, and contact you or your guardian when needed.',
  'We collect your name, phone number, email, date of birth, address, guardian and emergency contacts, and study or work details. No documents or photographs are uploaded.',
  'Only the hostel owner and authorised staff can see them. Nook stores them for the hostel. Verification codes are sent through a WhatsApp messaging provider.',
  'Your details are not sold or used for advertising.',
  'To see, correct or delete your details, ask the hostel. Records the hostel must keep, such as payments, may be retained.',
];
