// A consultation as it is kept.

export type ConsultationStatus = 'reserving' | 'booked' | 'rescheduled' | 'unconfirmed' | 'cancelled';

export interface Consultation {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  company: string;
  jobTitle: string;
  /** One of the topics in contracts/consultations (such as "ai-strategy"). */
  topic: string;
  message: string;
  industry: string | null;
  originPage: string | null;
  /** The campaign tags the person arrived with, as JSON text. */
  campaign: string | null;
  marketingConsent: boolean;
  attendeeTimeZone: string;
  startAt: string;
  endAt: string | null;
  status: ConsultationStatus;
  providerUid: string | null;
  hostKey: string | null;
  hostName: string | null;
  hostEmail: string | null;
  updatedAt: string;
  notifiedAt: string | null;
  notifyAttempts: number;
  lastError: string | null;
}
