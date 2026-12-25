// Reading a purchase order's fields from its text (ENG-746): what the usual labels say, and nothing guessed where the
// text does not say it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { datesIn, periodMonths, readPurchaseOrderFields } from '../../src/services/billing/purchaseOrderReading.service.ts';

const LETTER = `Defence BattleLab Ltd
PURCHASE ORDER
PO Number: PO-77812
Date: 3 January 2027
Supplier: Silo Technologies Ltd

Invoice address:
Defence BattleLab Ltd
Accounts Payable
1 Parade Road
Salisbury SP4 0AA

Please send invoices to Accounts.Payable@battlelab.example
Our buyer: dana.ops@battlelab.example

Description: Silo Enterprise subscription for the period 1 January 2027 to 31 December 2027
Platform fee  £30,000.00
Seats (25)    £15,000.00
Subtotal      £45,000.00
VAT 20%       £9,000.00
Total         £54,000.00`;

test('a purchase order laid out as most are: every field read', () => {
  assert.deepEqual(readPurchaseOrderFields(LETTER), {
    poNumber: 'PO-77812', amount: '54000.00', currency: 'GBP', buyer: 'Defence BattleLab Ltd',
    accountsEmail: 'accounts.payable@battlelab.example',
    billingAddress: 'Defence BattleLab Ltd, Accounts Payable, 1 Parade Road, Salisbury SP4 0AA',
    periodStart: '2027-01-01', periodEnd: '2027-12-31',
  });
});

test('other layouts: labels on the next line, numeric dates, a total in words of its own, currency by code', () => {
  const fields = readPurchaseOrderFields(`Order Number
4500012345
Buyer: Northwind Water Ltd
Service period: 01/04/2027 - 31/03/2028
Order total GBP 12,500.00
Contact: finance@northwind.example`);
  assert.deepEqual([fields.poNumber, fields.buyer, fields.periodStart, fields.periodEnd, fields.amount, fields.currency, fields.accountsEmail],
    ['4500012345', 'Northwind Water Ltd', '2027-04-01', '2028-03-31', '12500.00', 'GBP', 'finance@northwind.example']);
});

test('nothing guessed: what the text does not say is empty', () => {
  assert.deepEqual(readPurchaseOrderFields('Thank you for your business.'), {
    poNumber: null, amount: null, currency: null, buyer: null, accountsEmail: null, billingAddress: null, periodStart: null, periodEnd: null,
  });
});

test('dates as written in the UK, and months as billing counts them, both days included', () => {
  assert.deepEqual(datesIn('from 1st Feb 2027 to 2027-03-31, then 31/02/2027'), ['2027-02-01', '2027-03-31'], 'an impossible date is not one');
  assert.equal(periodMonths('2027-01-01', '2027-12-31'), 12);
  assert.equal(periodMonths('2027-01-01', '2027-03-31'), 3);
});
