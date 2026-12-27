// The billing service (spec 71, 74, 75): subscriptions, entitlements, the payment webhook,
// billing status, purchases, and Enterprise contracts with their
// invoices, manual payments and sweeps. Compiled out of the sovereign cell (spec 7): it
// refuses to start in a build without the payment capability.

import { receivePaymentEvent } from '../../contracts/billing/paymentEvent.contract.ts';
import { purchase } from '../../contracts/billing/purchase.contract.ts';
import * as c from '../../contracts/billing/contract.contract.ts';
import { setBillingStatus } from '../../contracts/billing/staff.contract.ts';
import { changeSubscription, openBillingPortal, readBilling, readPaymentStanding, startCheckout } from '../../contracts/billing/subscription.contract.ts';
import { change as changePlan, replayChange } from '../../services/billing/subscriptions.service.ts';
import { startPilot } from '../../contracts/billing/pilot.contract.ts';
import { createPilots } from '../../services/billing/pilots.service.ts';
import { listSiloCharges } from '../../contracts/billing/siloCharges.contract.ts';
import { buySeats, syncSeatCount } from '../../contracts/billing/seats.contract.ts';
import { autoTopUp } from '../../contracts/billing/autoTopup.contract.ts';
import { createSeatSync } from '../../services/billing/seats.service.ts';
import { autoTopUp as buyTopUp } from '../../services/billing/autoTopup.service.ts';
import { createSiloCharges } from '../../services/billing/siloCharges.service.ts';
import * as sa from '../../contracts/billing/storageAllowance.contract.ts';
import * as lc from '../../contracts/billing/ledger.contract.ts';
import { createLedger } from '../../services/billing/ledger.service.ts';
import { createLedgerSync } from '../../services/billing/ledgerSync.service.ts';
import { createPurchaseOrders } from '../../services/billing/purchaseOrders.service.ts';
import * as po from '../../contracts/billing/purchaseOrder.contract.ts';
import { createOcr, type OcrEngine } from '../../infra/ocr.infra.ts';
import { staffOf } from '../../services/billing/contracts.service.ts';
import { createStorageAllowances } from '../../services/billing/storageAllowance.service.ts';
import * as ca from '../../contracts/billing/computeAllowance.contract.ts';
import { createComputeAllowances } from '../../services/billing/computeAllowance.service.ts';
import { required } from '../../config/index.config.ts';
import { billingController } from '../../controllers/billing/billing.controller.ts';
import { contractController } from '../../controllers/billing/contract.controller.ts';
import { route } from '../../infra/http.infra.ts';
import { createPaymentProvider, type PaymentProvider } from '../../infra/payments/payments.infra.ts';
import { defineService, type ServiceDefinition } from '../../infra/service.infra.ts';
import { createContracts } from '../../services/billing/contracts.service.ts';
import { createInvoicing } from '../../services/billing/invoicing.service.ts';
import { createSweeps, type Sweeps } from '../../services/billing/sweeps.service.ts';
import { AppError } from '../../utils/errors.util.ts';
import { sweepsWorker } from '../../workers/billing/sweeps.worker.ts';

export interface BillingOptions {
  /** The payment provider. Default: the configured provider's API. */
  payments?: PaymentProvider;
  /** The clock of the sweeps (tests move it). */
  now?: () => Date;
  /** Run the sweeps on their timer. Default true; tests call them directly. */
  sweep?: boolean;
  /** Hands the sweeps to a test. */
  onSweeps?: (sweeps: Sweeps) => void;
}

export function createBillingService(options: BillingOptions = {}): ServiceDefinition {
  return defineService({
    name: 'billing',
    needs: { postgres: ['control'], redis: ['data'] },
    create(deps) {
      const { config } = deps;
      if (!config.cell.capabilities.has('stripe')) {
        throw new AppError('configuration', 'billing is compiled out of this build (spec 7); entitlements come from a staff path', {
          code: 'config.billing.not_in_build',
        });
      }
      const payments = options.payments ?? createPaymentProvider(required(config.payments, 'PAYMENTS_API_KEY'));
      const billingDeps = { config, databases: deps.databases, services: deps.services, payments, logger: deps.logger };
      const controller = billingController(billingDeps);
      const enterprise = { ...billingDeps, contracts: config.contracts };
      const ledger = createLedger(billingDeps);
      const ledgerSync = createLedgerSync(billingDeps);
      const invoicing = createInvoicing(billingDeps);
      const k = contractController(createContracts(enterprise), invoicing);
      // ENG-746: purchase orders, a scan read by the cell's OCR, started only when one needs it.
      let ocr: OcrEngine | undefined;
      const purchaseOrders = createPurchaseOrders(billingDeps, invoicing, () => (ocr ??= createOcr()));
      const sweeps = createSweeps(enterprise, options.now);
      const siloCharges = createSiloCharges(billingDeps);
      const allowances = createStorageAllowances(billingDeps);
      const compute = createComputeAllowances(billingDeps);
      const seats = createSeatSync(billingDeps);
      const topUps = { ...billingDeps, autoTopupsPerDay: config.contracts.autoTopupsPerDay };
      const pilots = createPilots(billingDeps, options.now);
      options.onSweeps?.(sweeps);
      return {
        workers: options.sweep === false ? [] : [sweepsWorker(sweeps, config.contracts.sweepSeconds * 1000, deps.logger),
          // ENG-714: Silo's ledger's invoices read back, for any payment a webhook missed.
          ...(config.ledger.app === undefined ? [] : [ledgerSync.worker()])],
        routes: [
          route(receivePaymentEvent, controller.receivePaymentEvent),
          route(startCheckout, controller.startCheckout),
          // The fixed paid pilot (decision 2026-11-27).
          route(startPilot, {
            handle: ({ body }, ctx) => pilots.start(ctx, body),
            resultRef: () => 'pilot',
            replay: (_ref, ctx) => pilots.replayStart(ctx),
          }),
          // A subscription's plan changed (ENG-744): a dearer one now, a cheaper one at renewal.
          route(changeSubscription, {
            handle: ({ body }, ctx) => changePlan(billingDeps, ctx, body),
            resultRef: () => 'changed',
            replay: (_ref, ctx) => replayChange(billingDeps, ctx),
          }),
          route(openBillingPortal, controller.openBillingPortal),
          route(readBilling, controller.readBilling), route(readPaymentStanding, controller.readPaymentStanding),
          // Siloes at provider cost plus 10%, per line (74.1).
          route(listSiloCharges, { handle: ({ query }, ctx) => siloCharges.list(ctx, query.period) }),
          // Seat counts synced with the provider (72.2, 74.5).
          route(buySeats, {
            handle: ({ body }, ctx) => seats.buy(ctx, body.seats),
            resultRef: (out) => `${out.seatCount}.${out.added}`,
            replay: async (ref) => ({ seatCount: Number(ref!.split('.')[0]), added: Number(ref!.split('.')[1]) }),
          }),
          route(syncSeatCount, { handle: (_input, ctx) => seats.sync(ctx.request.organisationId!, ctx.correlationId) }),
          // Auto top-up's purchase, asked by metering (73.4).
          route(autoTopUp, { handle: ({ body }, ctx) => buyTopUp(topUps, ctx, body) }),
          route(purchase, controller.purchase),
          route(setBillingStatus, controller.setBillingStatus),
          route(c.quoteContract, k.quoteContract), route(c.createContract, k.createContract), route(c.amendContractDraft, k.amendContractDraft),
          route(c.approveContractMargin, k.approveContractMargin), route(c.activateContract, k.activateContract),
          route(c.amendContract, k.amendContract), route(c.renewContract, k.renewContract),
          route(c.setContractRenewalState, k.setContractRenewalState), route(c.listContracts, k.listContracts),
          route(c.readOwnContracts, k.readOwnContracts), route(c.contractUsage, k.contractUsage),
          route(c.raiseContractInvoice, k.raiseContractInvoice), route(c.recordManualInvoice, k.recordManualInvoice),
          route(c.recordManualPayment, k.recordManualPayment),
          route(c.sendContractInvoice, k.sendContractInvoice), route(c.listInvoices, k.listInvoices),
          // ENG-682: Data Silo storage allowances, set by staff; usage against them, and requests for more, by customers.
          // ENG-714: Silo's Xero, connected and disconnected by staff.
          route(lc.startLedgerConnection, { handle: (_input, ctx) => ledger.start(ctx) }),
          route(lc.completeLedgerConnection, { handle: ({ body }, ctx) => ledger.complete(ctx, body) }),
          route(lc.readLedgerConnection, { handle: () => ledger.read() }),
          route(lc.disconnectLedger, { handle: (_input, ctx) => ledger.disconnect(ctx) }),
          route(lc.receiveLedgerEvent, { handle: ({ body }, ctx) => ledgerSync.receive(body, ctx.correlationId) }),
          route(po.uploadPurchaseOrder, { handle: ({ params, body }, ctx) => purchaseOrders.upload(ctx, params.contractId, body) }),
          route(po.listPurchaseOrders, { handle: ({ query }, ctx) => purchaseOrders.list(ctx, query) }),
          route(po.readPurchaseOrder, { handle: ({ params }, ctx) => purchaseOrders.read(ctx, params.purchaseOrderId) }),
          route(po.readPurchaseOrderFile, { handle: ({ params }, ctx) => purchaseOrders.file(ctx, params.purchaseOrderId) }),
          route(po.updatePurchaseOrder, { handle: ({ params, body }, ctx) => purchaseOrders.update(ctx, params.purchaseOrderId, body) }),
          route(po.invoicePurchaseOrder, { handle: ({ params, body }, ctx) => purchaseOrders.invoice(ctx, params.purchaseOrderId, body) }),
          route(po.listContractInvoicesForStaff, { handle: ({ query }, ctx) => purchaseOrders.listContractInvoices(ctx, query.limit) }),
          route(lc.syncLedger, { handle: (_input, ctx) => { staffOf(ctx); return ledgerSync.sync(ctx.correlationId); } }),
          route(c.creditContractInvoice, { handle: ({ params, body }, ctx) => ledgerSync.credit(ctx, params.invoiceId, body) }),
          route(sa.setStorageAllowance, { handle: ({ body }, ctx) => allowances.set(ctx, body) }),
          route(sa.readStorageAllowances, { handle: (_input, ctx) => allowances.read(ctx) }),
          route(sa.answerStorageQuoteRequest, { handle: ({ params, body }, ctx) => allowances.answer(ctx, params.requestId, body) }),
          route(sa.listOpenStorageQuoteRequests, { handle: (_input, ctx) => allowances.listOpen(ctx) }),
          route(sa.readStorageStanding, { handle: (_input, ctx) => allowances.standing(ctx) }),
          route(sa.requestStorageQuote, { handle: ({ body }, ctx) => allowances.request(ctx, body) }),
          // ENG-692 (D-16): Data Silo compute allowances, the same way; at 100% statements and loads stop until raised.
          route(ca.setComputeAllowance, { handle: ({ body }, ctx) => compute.set(ctx, body) }),
          route(ca.readComputeAllowances, { handle: (_input, ctx) => compute.read(ctx) }),
          route(ca.answerComputeQuoteRequest, { handle: ({ params, body }, ctx) => compute.answer(ctx, params.requestId, body) }),
          route(ca.listOpenComputeQuoteRequests, { handle: (_input, ctx) => compute.listOpen(ctx) }),
          route(ca.readComputeStanding, { handle: (_input, ctx) => compute.standing(ctx) }),
          route(ca.requestComputeQuote, { handle: ({ body }, ctx) => compute.request(ctx, body) }),
        ],
      };
    },
  });
}

export const service = createBillingService();
