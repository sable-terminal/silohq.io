// The consultation's topics (8 Dec 2026): what a person may choose to talk about, by the name the server takes
// (website/server contracts/consultations) and the words people read.

export const TOPICS = [
  { value: 'ai-strategy', label: 'AI adoption and strategy' },
  { value: 'process-improvement', label: 'Business process improvement' },
  { value: 'systems-integration', label: 'Enterprise systems integration' },
  { value: 'intelligent-automation', label: 'Intelligent automation' },
  { value: 'operational-efficiency', label: 'Operational efficiency' },
  { value: 'digital-transformation', label: 'Digital transformation' },
  { value: 'engineering-workflows', label: 'Engineering and technical workflows' },
  { value: 'growth-strategy', label: 'Business growth and commercial strategy' },
  { value: 'other', label: 'Other' },
] as const;

export const CONSULTATION_HREF = '/consultation';
export const consultationHref = (industry?: string): string => (industry === undefined ? CONSULTATION_HREF : `${CONSULTATION_HREF}?industry=${industry}`);
