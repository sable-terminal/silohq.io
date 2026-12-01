// Text as people read it (D381, D383): what Silo's AI is given to read values from. A system may send text encoded (a
// mail body in base64) or as markup; the AI reads it as the person would see it.

/** Text as people read it: base64 (as mail systems send bodies) decoded where it decodes to text, markup reduced to words. */
export function readableText(value: string): string {
  let text = value;
  const compact = value.trim();
  if (compact.length >= 40 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    const decoded = Buffer.from(compact.replaceAll('-', '+').replaceAll('_', '/'), 'base64').toString('utf8');
    const printable = decoded.replace(/[^\p{L}\p{N}\p{P}\p{S}\s]/gu, '');
    if (decoded.length > 0 && printable.length / decoded.length > 0.9) text = decoded;
  }
  if (/<[a-z!/][^>]*>/i.test(text)) {
    text = text.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&pound;|&#163;/g, '£').replace(/&euro;|&#8364;/g, '€').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
  }
  return text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
