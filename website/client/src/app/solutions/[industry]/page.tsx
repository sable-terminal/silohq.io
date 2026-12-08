import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { INDUSTRIES, industryHref, industryOf } from '../../../content/industries.content.ts';
import { IndustryPage } from '../../../views/solutions/industry.view.tsx';

type Params = { params: Promise<{ industry: string }> };

/** Only the industries in content/industries.content.ts: anything else is not found. */
export const dynamicParams = false;

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ industry: i.slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const industry = industryOf((await params).industry);
  if (industry === undefined) return {};
  const url = industryHref(industry.slug);
  return {
    title: industry.meta.title,
    description: industry.meta.description,
    alternates: { canonical: url },
    openGraph: { title: `${industry.meta.title} · Silo`, description: industry.meta.description, url },
  };
}

export default async function Page({ params }: Params) {
  const industry = industryOf((await params).industry);
  if (industry === undefined) notFound();
  return <IndustryPage industry={industry} />;
}
