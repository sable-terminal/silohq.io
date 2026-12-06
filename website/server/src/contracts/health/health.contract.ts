// GET /health: that the server is up, for a load balancer or a person checking it.

import { z } from 'zod';

export const healthResponse = z.object({
  status: z.literal('ok'),
  service: z.literal('website-server'),
});

export type HealthResponse = z.infer<typeof healthResponse>;
