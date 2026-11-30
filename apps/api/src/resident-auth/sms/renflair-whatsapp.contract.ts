/**
 * THE ONE PLACE where Renflair's WhatsApp response contract is (or will be) implemented.
 *
 * Everything the adapter knows about the REQUEST is in renflair-whatsapp.provider.ts and is evidenced by Renflair's own page and
 * sample (docs/resident-portal/RENFLAIR_WHATSAPP_ADAPTER.md, section 2). Everything about the RESPONSE belongs here and nowhere else:
 * the provider contains no response-format parsing at all (a test enforces it), so finishing the integration is a change to THIS file.
 *
 * STATUS: IMPLEMENTED FROM OBSERVED EVIDENCE (2026-11-27).
 *
 * Evidence: two owner-captured replies from whatsapp.renflair.in/V1.php (revision 3 of capture tool):
 *   - Valid key:    HTTP 200 {"message":"Message Successfully Delivered","status":"SUCCESS"}
 *   - Invalid key:  HTTP 200 {"message":"INCORRECT API KEY","status":"FAILED"}
 *
 * This is OBSERVED EVIDENCE, not Renflair's written contract. It is ONE observation per case.
 * Success means Renflair ACCEPTED the request (status=SUCCESS). It does NOT prove WhatsApp delivery.
 * The owner separately reported messageArrivedOnWhatsApp=true for the valid case.
 *
 * CONTRACT: only HTTP 200 with a JSON object whose `status` field is exactly "SUCCESS" is accepted.
 * Everything else (non-200, non-JSON, empty, wrong status, lowercase, missing field) is a failure.
 */
export interface RenflairResponseContract {
  /** True ONLY when the observed success response says the provider accepted the message. Anything else is a failure. */
  isAccepted(httpStatus: number, bodyText: string): boolean;
}

/**
 * Observed evidence contract (2026-11-27).
 * Accepts ONLY: HTTP 200 + JSON body with status === "SUCCESS".
 * Rejects: non-200, non-JSON, empty, status !== "SUCCESS" (including "FAILED", "success", missing, etc.).
 */
export const RENFLAIR_WHATSAPP_CONTRACT: RenflairResponseContract = {
  isAccepted(httpStatus: number, bodyText: string): boolean {
    if (httpStatus !== 200) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return obj.status === 'SUCCESS';
  },
};

/** Upper bound on the response text read from the provider. A contract needs a short status body, never a large one. */
export const MAX_RESPONSE_BYTES = 4096;
