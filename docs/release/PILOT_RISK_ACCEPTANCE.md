# Pilot Risk Acceptance --- Deferred Manual Restore Drill

**Status: DRAFT --- owner completion and signature required.**\
**Backup/restore readiness is NOT established. This document does not
authorize production activity.**

-   **Candidate:** `74d4ed2eb6a33ad58df8d5404dd7d2d73c8e47cc` (PR #2,
    Draft)
-   **Scope:** Initial Owner + Property Manager pilot only.
-   **Restricted functionality:** Phase 4 transfers, assignment
    adoption, and correction application remain disabled. The `STAFF`
    role does not exist.

> **Owner instruction:** This is an unsigned decision document. Complete
> every owner-choice field, then sign Section 5 personally. Do not mark
> any item as verified unless you have checked it.

## 1. Deferred work and unknowns

  -----------------------------------------------------------------------
  Item                                Current state
  ----------------------------------- -----------------------------------
  Full manual **Path A** restore      **Deferred until after the first
  drill (platform backup → new        pilot. Not executed.**
  service → isolated staging drill    
  with `--with-acl`)                  

  Recovery time objective (RTO)       **Unmeasured.** The 4-hour figure
                                      is a provisional planning target
                                      only.

  Automated production database       **Not verified.** No evidence
  backups                             exists in the repository; the
                                      runbook evidence log says "not
                                      done".

  Backup retention                    Planning targets only: RPO 24
                                      hours; proposed retention of 14
                                      daily / 8 weekly / 12 monthly
                                      backups for a Layer 2 copy that
                                      does not exist. Platform retention
                                      is **not recorded**.

  Independent encrypted off-platform  **Not implemented.** Option A is
  backup                              intended; no off-platform backup
                                      has been taken.

  Deputy operator                     **None.** The owner is the sole
                                      operator; passphrase custody is not
                                      independent.

  Production backup demonstrated to   **Unknown.** No production backup
  be restorable                       has been restored.
  -----------------------------------------------------------------------

### Work completed that does not establish production backup readiness

A restore rehearsal using scratch synthetic data exercised the script
and procedure. The ACL verification script was validated against a
disposable local PostgreSQL 17 database: the CI-like baseline produced 0
violations, and all 31 of 31 injected deviations were detected.

These tests do **not** prove that a production backup exists, is
current, or can be restored.

## 2. Risks proposed for temporary owner acceptance

1.  **Data loss:** If the production database or its host is lost or
    corrupted, recovery may be impossible or limited to a platform
    backup whose existence, age, and restorability are unverified.
    Payments, bookings, and check-ins since the last good backup could
    be lost. The planning target is 24 hours, but the actual recovery
    point is unknown. Records may need to be reconstructed from paper
    receipts and bank / UPI statements (`BACKUP_RESTORE.md`, §6.4).
2.  **Unknown recovery time:** The service could remain unavailable for
    longer than the provisional 4-hour planning target.
3.  **Single point of failure:** There is one operator and one
    passphrase-custody path. Loss of the password manager and its
    recovery method could make an encrypted backup unreadable.
4.  **No second failure domain:** Without an off-platform copy, loss of
    the hosting account or accidental service deletion could remove both
    production data and backups.
5.  **Untested recovery of the six-migration schema chain:** A failed
    production migration may leave partial DDL and a P3009 migration
    lock. Recovery by forward repair or restore has not been rehearsed
    using production data.
6.  **Production permissions unverified:** Production runtime grants
    have not been compared with the CI-tested permission matrix.

## 3. Owner-selected conditions --- complete every row

Select one choice in each row and fill in requested details. These are
recommendations, not preselected owner decisions.

  --------------------------------------------------------------------------------------------------
  Condition                           Owner decision
  ----------------------------------- --------------------------------------------------------------
  Record production backup schedule,  ☐ Required ☐ Not required
  retention, and latest successful    
  backup timestamp before launch      
  (evidence M1/M2)                    

  Take a named manual backup before   ☐ Required ☐ Not required
  the first production migration, if  
  supported by the platform           

  Limit pilot scope / data volume     ☐ Yes ☐ No. If yes, specify property and maximum resident/bed
                                      count:
                                      \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_

  Confirm merge to `main` does        ☐ Confirmed after checking Vercel and Railway ☐ Not confirmed
  **not** trigger production          
  deployment through web or API Git   
  integrations                        

  Complete first manual encrypted     ☐ Required by date: \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ ☐ Not
  off-platform dump                   required

  Record recovery contact /           ☐ Recorded. Contact and route:
  escalation route                    \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_ ☐
                                      Not recorded
  --------------------------------------------------------------------------------------------------

**Deployment verification rule:** Do not select "Confirmed" based only
on zero GitHub deployment records. Inspect the actual Vercel project Git
settings and Railway service source/deployment settings.

## 4. Review and expiry --- owner must complete

This acceptance covers the **initial pilot only**. It expires at the
earliest of:

-   Owner-defined expiry date:
    \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_
-   First production incident involving data loss
-   Any widening of pilot scope
-   Enabling any Phase 4 restricted feature

This acceptance is closed only after all three conditions are met:

-   A **passed** Path A drill using a real platform backup
    (`BACKUP_RESTORE.md`, §10, drill 2)
-   A **measured** recovery time
-   Owner ratification of the RPO and RTO

## 5. Owner acceptance and signature --- owner must complete

I understand that the full manual restore drill is **deferred**,
recovery time is **unmeasured**, automated production backups and their
retention are **unverified**, and backup/restore readiness is **NOT
established**. I have reviewed the risks and owner-selected conditions
above. I accept this temporary operational risk for the initial Owner +
Property Manager pilot on those terms.

  ----------------------------------------------------------------------------------------------------------------------------------
  Field                               Owner entry
  ----------------------------------- ----------------------------------------------------------------------------------------------
  Owner name                          \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_

  Date signed (YYYY-MM-DD)            \_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_

  Acceptance                          ☐ I accept the temporary operational risk described above.
  ----------------------------------------------------------------------------------------------------------------------------------

**Owner signature:**
\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_

------------------------------------------------------------------------

This document authorizes **no** production operation, infrastructure
change, merge, or deployment. Merge and deployment require separate
explicit authorization.
