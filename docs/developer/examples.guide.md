# Examples

**Developer › Code examples** has code for what people do most, in TypeScript, Python and Go, and with the CLI:

- a count in your model's names;
- proposing an Action and following it;
- Data Silo SQL, waiting for its rows;
- running a simulation;
- following a background job;
- receiving events.

Each example names what it reads from the environment, so it runs as it is once those are set. **Developer › API
explorer** gives the same for any one operation, as you filled it in.

## Receiving events

Silo tells your code when something happens with a webhook:

1. Make one in **Connect › Webhooks**: a name, an https address, and the events to send (the catalogue is
   `GET /api/v1/webhook-events`). Its signing secret is shown once.
2. Silo posts each event to that address as JSON, carrying identifiers, names, outcomes and times, never a record's
   values. Before each send, Silo checks that the webhook's owner may still see the change; if not, it holds the
   delivery back and its log says why.
3. Check each delivery before trusting it. Its `Silo-Signature` is `v1=` followed by the hex HMAC-SHA256 of
   `<Silo-Timestamp>.<the body>`, made with the secret. Refuse one older than five minutes, so a copy cannot be
   replayed.
4. Answer with a 2xx. Silo retries anything else, waiting 30 seconds and doubling to an hour, for 24 hours; then
   the delivery is set aside, and can be sent again from its log. `Silo-Event-Id` is the same on every retry, so use
   it to ignore an event you already handled.

```ts runnable
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Whether a delivery came from Silo: its signature over its timestamp and body, and not an old one replayed. */
function fromSilo(body: string, timestamp: string, signature: string, secret: string): boolean {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = 'v1=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

// A delivery as Silo would sign it, checked; and the same one altered, refused.
const secret = 'the secret shown when the webhook was made';
const body = JSON.stringify({ id: 'e1', type: 'action.executed' });
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = 'v1=' + createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
console.log(fromSilo(body, timestamp, signature, secret), fromSilo(body + ' ', timestamp, signature, secret));
```

From code, `POST /api/v1/webhooks/{id}/test` (`silo webhooks test <id>`) sends a webhook a signed test at once, and
`GET /api/v1/webhooks/{id}/deliveries` lists what it sent, each with every attempt. Making a webhook, and rotating its
secret, are done in Silo itself, since the secret is shown once.
