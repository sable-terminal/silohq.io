// The staff API routes the staff console calls (ENG-745), typed by the admin portal's own route definitions: their types
// only, so no server code reaches the browser. Each route's method and path is copied here, and
// app/web/tests/staffConsole.test.ts fails if one parts from the server's (contracts/admin-portal/staffApi.contract.ts).

import type * as S from '../../../../server/src/contracts/admin-portal/staffApi.contract.ts';
import type { StaffInput, StaffOutput } from '../../../../server/src/contracts/admin-portal/staffApi.contract.ts';

export interface StaffRoutes {
  startStaffSignIn: typeof S.startStaffSignIn;
  completeStaffSignIn: typeof S.completeStaffSignIn;
  startStaffKeyCheck: typeof S.startStaffKeyCheck;
  completeStaffKeyCheck: typeof S.completeStaffKeyCheck;
  listStaffKeys: typeof S.listStaffKeys;
  startStaffKeyAddition: typeof S.startStaffKeyAddition;
  addStaffKey: typeof S.addStaffKey;
  removeStaffKey: typeof S.removeStaffKey;
  listOperators: typeof S.listOperators;
  addOperator: typeof S.addOperator;
  issueOperatorKeyEnrolment: typeof S.issueOperatorKeyEnrolment;
  removeOperatorKeys: typeof S.removeOperatorKeys;
  readStaffSelf: typeof S.readStaffSelf;
  endStaffSession: typeof S.endStaffSession;
  listOrganisations: typeof S.listOrganisations;
  readOrganisation: typeof S.readOrganisation;
  quoteOrganisationContract: typeof S.quoteOrganisationContract;
  createOrganisationContract: typeof S.createOrganisationContract;
  listOrganisationContracts: typeof S.listOrganisationContracts;
  approveOrganisationContractMargin: typeof S.approveOrganisationContractMargin;
  activateOrganisationContract: typeof S.activateOrganisationContract;
  listEnterpriseEnquiries: typeof S.listEnterpriseEnquiries;
  updateEnterpriseEnquiry: typeof S.updateEnterpriseEnquiry;
  readXeroConnection: typeof S.readXeroConnection;
  startXeroConnection: typeof S.startXeroConnection;
  completeXeroConnection: typeof S.completeXeroConnection;
  disconnectXero: typeof S.disconnectXero;
  listOrganisationInvoices: typeof S.listOrganisationInvoices;
  raiseOrganisationContractInvoice: typeof S.raiseOrganisationContractInvoice;
  sendOrganisationInvoice: typeof S.sendOrganisationInvoice;
  checkXeroPayments: typeof S.checkXeroPayments;
  creditOrganisationInvoice: typeof S.creditOrganisationInvoice;
  uploadOrganisationPurchaseOrder: typeof S.uploadOrganisationPurchaseOrder;
  listOrganisationPurchaseOrders: typeof S.listOrganisationPurchaseOrders;
  readOrganisationPurchaseOrder: typeof S.readOrganisationPurchaseOrder;
  readOrganisationPurchaseOrderFile: typeof S.readOrganisationPurchaseOrderFile;
  updateOrganisationPurchaseOrder: typeof S.updateOrganisationPurchaseOrder;
  invoiceOrganisationPurchaseOrder: typeof S.invoiceOrganisationPurchaseOrder;
  listContractInvoices: typeof S.listContractInvoices;
  createContractOrganisationForStaff: typeof S.createContractOrganisationForStaff;
  listOrganisationDeployments: typeof S.listOrganisationDeployments;
  startOrganisationDeployment: typeof S.startOrganisationDeployment;
  completeOrganisationDeploymentStep: typeof S.completeOrganisationDeploymentStep;
  issueOrganisationDeploymentLink: typeof S.issueOrganisationDeploymentLink;
}

export type StaffRouteName = keyof StaffRoutes;
export type StaffIn<N extends StaffRouteName> = StaffInput<StaffRoutes[N]>;
export type StaffOut<N extends StaffRouteName> = StaffOutput<StaffRoutes[N]>;

/** Each route's method and path, as the admin portal serves it. */
export const STAFF_ROUTE_TABLE: { readonly [N in StaffRouteName]: { readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; readonly path: string } } = {
  startStaffSignIn: { method: 'POST', path: '/staff/v1/sso/start' },
  completeStaffSignIn: { method: 'POST', path: '/staff/v1/sso/complete' },
  startStaffKeyCheck: { method: 'POST', path: '/staff/v1/sso/key/options' },
  completeStaffKeyCheck: { method: 'POST', path: '/staff/v1/sso/key/complete' },
  listStaffKeys: { method: 'GET', path: '/staff/v1/keys' },
  startStaffKeyAddition: { method: 'POST', path: '/staff/v1/keys/options' },
  addStaffKey: { method: 'POST', path: '/staff/v1/keys' },
  removeStaffKey: { method: 'DELETE', path: '/staff/v1/keys/:keyId' },
  listOperators: { method: 'GET', path: '/staff/v1/operators' },
  addOperator: { method: 'POST', path: '/staff/v1/operators' },
  issueOperatorKeyEnrolment: { method: 'POST', path: '/staff/v1/operators/:operatorId/key-enrolment' },
  removeOperatorKeys: { method: 'POST', path: '/staff/v1/operators/:operatorId/keys/removal' },
  readStaffSelf: { method: 'GET', path: '/staff/v1/session' },
  endStaffSession: { method: 'DELETE', path: '/staff/v1/session' },
  listOrganisations: { method: 'GET', path: '/staff/v1/organisations' },
  readOrganisation: { method: 'GET', path: '/staff/v1/organisations/:organisationId' },
  quoteOrganisationContract: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts/quote' },
  createOrganisationContract: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts' },
  listOrganisationContracts: { method: 'GET', path: '/staff/v1/organisations/:organisationId/contracts' },
  approveOrganisationContractMargin: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts/:contractId/margin-approval' },
  activateOrganisationContract: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts/:contractId/activate' },
  listEnterpriseEnquiries: { method: 'GET', path: '/staff/v1/enterprise-enquiries' },
  updateEnterpriseEnquiry: { method: 'PATCH', path: '/staff/v1/enterprise-enquiries/:reference' },
  readXeroConnection: { method: 'GET', path: '/staff/v1/settings/xero' },
  startXeroConnection: { method: 'POST', path: '/staff/v1/settings/xero/connection-flows' },
  completeXeroConnection: { method: 'POST', path: '/staff/v1/settings/xero/connections' },
  disconnectXero: { method: 'POST', path: '/staff/v1/settings/xero/disconnection' },
  listOrganisationInvoices: { method: 'GET', path: '/staff/v1/organisations/:organisationId/invoices' },
  raiseOrganisationContractInvoice: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts/:contractId/invoices' },
  sendOrganisationInvoice: { method: 'POST', path: '/staff/v1/organisations/:organisationId/invoices/:invoiceId/send' },
  checkXeroPayments: { method: 'POST', path: '/staff/v1/settings/xero/checks' },
  creditOrganisationInvoice: { method: 'POST', path: '/staff/v1/organisations/:organisationId/invoices/:invoiceId/credits' },
  uploadOrganisationPurchaseOrder: { method: 'POST', path: '/staff/v1/organisations/:organisationId/contracts/:contractId/purchase-orders' },
  listOrganisationPurchaseOrders: { method: 'GET', path: '/staff/v1/organisations/:organisationId/purchase-orders' },
  readOrganisationPurchaseOrder: { method: 'GET', path: '/staff/v1/organisations/:organisationId/purchase-orders/:purchaseOrderId' },
  readOrganisationPurchaseOrderFile: { method: 'GET', path: '/staff/v1/organisations/:organisationId/purchase-orders/:purchaseOrderId/file' },
  updateOrganisationPurchaseOrder: { method: 'PATCH', path: '/staff/v1/organisations/:organisationId/purchase-orders/:purchaseOrderId' },
  invoiceOrganisationPurchaseOrder: { method: 'POST', path: '/staff/v1/organisations/:organisationId/purchase-orders/:purchaseOrderId/invoice' },
  listContractInvoices: { method: 'GET', path: '/staff/v1/contract-invoices' },
  createContractOrganisationForStaff: { method: 'POST', path: '/staff/v1/organisations' },
  listOrganisationDeployments: { method: 'GET', path: '/staff/v1/organisations/:organisationId/deployments' },
  startOrganisationDeployment: { method: 'POST', path: '/staff/v1/organisations/:organisationId/deployments' },
  completeOrganisationDeploymentStep: { method: 'POST', path: '/staff/v1/organisations/:organisationId/deployments/:deploymentId/steps/:key' },
  issueOrganisationDeploymentLink: { method: 'POST', path: '/staff/v1/organisations/:organisationId/deployments/:deploymentId/link' },
};

/** The staff capabilities each route needs, any one of them: what the console disables, and says, when it is missing. */
export const STAFF_ROUTE_NEEDS: { readonly [N in StaffRouteName]?: readonly string[] } = {
  listOrganisations: ['contracts.quote', 'contracts.manage', 'operations.view'],
  readOrganisation: ['contracts.quote', 'contracts.manage', 'operations.view'],
  quoteOrganisationContract: ['contracts.quote', 'contracts.manage'],
  createOrganisationContract: ['contracts.quote', 'contracts.manage'],
  listOrganisationContracts: ['contracts.quote', 'contracts.manage', 'operations.view'],
  approveOrganisationContractMargin: ['contracts.manage'],
  activateOrganisationContract: ['contracts.manage'],
  listEnterpriseEnquiries: ['contracts.quote'],
  updateEnterpriseEnquiry: ['contracts.quote'],
  readXeroConnection: ['contracts.quote', 'contracts.manage', 'operations.view'],
  startXeroConnection: ['contracts.manage'],
  completeXeroConnection: ['contracts.manage'],
  disconnectXero: ['contracts.manage'],
  listOrganisationInvoices: ['contracts.quote', 'contracts.manage', 'operations.view'],
  raiseOrganisationContractInvoice: ['contracts.manage'],
  sendOrganisationInvoice: ['contracts.manage'],
  checkXeroPayments: ['contracts.manage'],
  creditOrganisationInvoice: ['contracts.manage'],
  uploadOrganisationPurchaseOrder: ['contracts.manage'],
  listOrganisationPurchaseOrders: ['contracts.quote', 'contracts.manage', 'operations.view'],
  readOrganisationPurchaseOrder: ['contracts.quote', 'contracts.manage', 'operations.view'],
  readOrganisationPurchaseOrderFile: ['contracts.quote', 'contracts.manage', 'operations.view'],
  updateOrganisationPurchaseOrder: ['contracts.manage'],
  invoiceOrganisationPurchaseOrder: ['contracts.manage'],
  listContractInvoices: ['contracts.quote', 'contracts.manage', 'operations.view'],
  createContractOrganisationForStaff: ['contracts.quote', 'contracts.manage'],
  listOrganisationDeployments: ['contracts.quote', 'contracts.manage', 'operations.view'],
  startOrganisationDeployment: ['contracts.manage'],
  completeOrganisationDeploymentStep: ['contracts.manage'],
  issueOrganisationDeploymentLink: ['contracts.manage'],
  listOperators: ['staff.review'],
  addOperator: ['staff.manage'],
  issueOperatorKeyEnrolment: ['staff.manage'],
  removeOperatorKeys: ['staff.manage'],
};
