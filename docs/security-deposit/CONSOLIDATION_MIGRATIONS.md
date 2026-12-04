# Consolidation migration inventory

Authoritative committed foundation: 32 migrations. Authoritative working tree: 33 (includes an unapplied notice draft). Older committed foundation: 26. Older working tree: 27 (includes its unapplied notice draft). Integration: 33. All 26 shared historical SQL files are identical; all 32 authoritative historical files are unchanged. Earlier 25/26 counts in the readiness audit refer to its November snapshot, not the present trees.

Backup migration-name fingerprint (sorted names, one newline each): `0e1fdca60741f2e12730459c9c268894f139db6d9a89bed86956a8f4670cec50`. Set `BACKUP_EXPECTED_MIGRATIONS_SHA256` to this only for a database verified to have this exact successfully applied chain and no unfinished migrations. Existing 32-migration databases retain their prior approved fingerprint until the notice migration succeeds.

| Migration                                                 | SHA-256                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------ |
| `20261031154500_slice_2_2_foundation`                     | `b7f83263a0bbe212148640a337cef02cc87fee68a73eb55da4ebcd639ae26b78` |
| `20261101093228_add_resident_model`                       | `6ca8032d014afb54495d9f65906af87d7943ab4607f85ae360feb18ee66f7c49` |
| `20261101101417_add_enquiry_lead_management`              | `30ec8911eb755493ed03a87ddd47bd5517c13d31f5354f0fc32b5d0ab844bdd6` |
| `20261101101956_add_archived_enquiry_status`              | `b0983694d944527a0caec4712306c2d028e8ed5276799b0d8b1da6804e121bae` |
| `20261101104957_add_booking_reservation`                  | `f1d239d69d2550e1a2d95e981f2e9a90aef73bb8b0c03d699c2fc64b48318e56` |
| `20261101110350_add_admission_model`                      | `4719d3d2226121288aa55689f22db574c325c04594511768f2daab55ba923075` |
| `20261101113306_add_checkin_checkout`                     | `e86d6219840a5c69072962ca40a230d55b1316283ca740b7afc61b94ebc79c8b` |
| `20261101130000_add_finance_billing`                      | `0eab8226890957ef6186aaa74149dea60433b5f9632fed5e50d56f11a8c4423a` |
| `20261101150000_add_payment_idempotency`                  | `af4b3fc25da0e2d08c182ebaaf80c46d6c7d755b7506c1570f7caf16771cbf01` |
| `20261101170000_add_financial_corrections`                | `32aafd3ec28eeb97c17ed9ae1b48ddfe82bc80d5e4fd6177ca853704d63997c9` |
| `20261101190000_tenant_composite_keys_phase_3_3_to_3_5`   | `6926135a839c888456564af6af8f69b91713de6d11c18a83c3aa4d10fe204f7a` |
| `20261101210000_admission_and_lifecycle_integrity`        | `cfbeee4146df18a3bf8f2bb4646d98742ed86d4f6a01238f4194b3eccd1c03cf` |
| `20261102100000_account_security`                         | `efcd898006bcf43bc827b532ec05c58b4806834f389be7207d7bfd3c4848fb58` |
| `20261103090000_payment_receipt_snapshot`                 | `09e38f4af45c2d6580981f14f99a6f10779d79f5b45840903354b2566e537a3d` |
| `20261103100000_invoice_void_record`                      | `6e04541e0f06d1462590672fc9b6789100b20a5993ea59ef0aa8bd3339987d3a` |
| `20261103110000_invoice_guard_hardening`                  | `fcc7c4a607a7f49aad5a916836eb4dc24925ce9046aa3fc7b95ce509cce3c797` |
| `20261103120000_invoice_status_consistency`               | `c66d1a696e20c3b74b0b9bdff41aa31a9876a482c351d487aaddbc4223e625e7` |
| `20261103130000_invoice_active_uniqueness`                | `a657461c3ba28a1bcf4cfb8ee762f1e57cc930deceb43d1232fba55f694c1d99` |
| `20261108120000_p4_2_corrections`                         | `c163bc40de9a133623afca817ef5ece54b4a6cc5b233bf0719cc65b120aae939` |
| `20261110100000_p4_2_correction_guards`                   | `60c434ca592f8b27a042df3990030a7c27a4abfa64f2112b50f1b61ff45ab87e` |
| `20261110110000_p4_3_transfers`                           | `ba77b8e257c90665d8ae1b7339b6a6205c8b9627958d1e8ca54273d100bd5d1f` |
| `20261110120000_transfer_command_receipts`                | `98c532ceb162cd8983b21745a2cb9c9b178435f7bf65460be4117ec9a6f96942` |
| `20261111110000_assignment_replacements_transfer_reviews` | `74bd229246a7b4f94512fc4ca0b3b454f74c011a6abbd3e7e763e7d0a550b970` |
| `20261111130000_assignment_replacement_chain_guards`      | `e969606be1f87a2b4b1e86f67c9e280112f2b6be7bf58c5efa65993e040b1b0f` |
| `20261119100000_resident_otp_auth`                        | `ac87503d6b047c428a44dfbbdcb30f5f52048c21848a8a3aa26b1015a3531558` |
| `20261128100000_security_deposit_v1`                      | `8ffc25fdee70d043ddfa2441f048550f5cebf44337327c9c0196aa2d671ceefb` |
| `20261203090000_hostel_public_id`                         | `30280f4e1f78f37118d797c2988177690e0307a0d5f64f656158f1f06740c099` |
| `20261204090000_resident_registration`                    | `e1f7e271c38cdeb6ffc5a28941e9f54df7675bc782d6c6886473f552b8891dad` |
| `20261205090000_hostel_layouts`                           | `82408ff16a20f7068cdc0d360581a70fb8f99c1ec803cc6f1d0f5b1497765072` |
| `20261206090000_platform_admin`                           | `af2bc6968abcdf2029e83d8f08e177b73e2024d9f22e1b0ae35ff67c6e828c61` |
| `20261207090000_platform_hostel_management`               | `8a19da6487997fa8e9fd220beab2b15e7d7b77d155826d29d2add88c330a991a` |
| `20261208090000_security_deposit_v1_1`                    | `0a49bab9b7238ace24bba66028cea3c7f5ce093f4980fb9c90279845bcd0e382` |
| `20261208100000_vacating_notices`                         | `e1c1c715cc64b56f3ae865a81a4efea58d2e8c4401146b295b7e462680eb6fa1` |

Historical SQL is never rewritten. The older `20261204100000_vacating_notices` draft was not added: it sorts before authoritative prerequisites. Its approved replacement is the new, unique `20261208100000_vacating_notices`. Both original drafts are retained in the verified permanent preservation archives. The older repository's draft remains untouched; the authoritative uncommitted draft is replaced through reviewed consolidation.
