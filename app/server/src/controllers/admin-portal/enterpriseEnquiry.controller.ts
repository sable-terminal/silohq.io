// An Enterprise enquiry from the sign-up page, forwarded by the gateway: thin, over
// services/admin-portal/enterpriseEnquiries. There is no organisation or person yet.

import type * as e from '../../contracts/admin-portal/enterpriseEnquiry.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { EnterpriseEnquiries } from '../../services/admin-portal/enterpriseEnquiries.service.ts';

export interface EnterpriseEnquiryHandlers {
  submit: RouteHandlers<typeof e.submitEnterpriseEnquiry>;
}

export function enterpriseEnquiryController(enquiries: EnterpriseEnquiries): EnterpriseEnquiryHandlers {
  return {
    submit: { handle: (input, ctx) => enquiries.submit(input.body, ctx.correlationId) },
  };
}
