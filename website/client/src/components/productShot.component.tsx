// A real Silo screen, framed, with what it shows and where it came from. Every screen on the site is Silo as built,
// captured from a running Silo connected to a synthetic company's systems; the caption always says so.

import Image, { type StaticImageData } from 'next/image';
import type { ReactNode } from 'react';
import styles from './productShot.component.module.css';

export function ProductShot({ image, alt, caption, sizes, priority = false }: {
  image: StaticImageData;
  /** What the screen says, for someone who cannot see it. */
  alt: string;
  caption?: ReactNode;
  /** The width the image is shown at, for the browser to pick a size: see next/image. */
  sizes: string;
  priority?: boolean;
}) {
  return (
    <figure className={styles.figure}>
      <div className={styles.frame}>
        {/* A browser's window, as Silo is used: in the browser. */}
        <div className={styles.chrome} aria-hidden="true"><span /><span /><span /></div>
        <Image src={image} alt={alt} sizes={sizes} priority={priority} placeholder="blur" className={styles.image} />
      </div>
      <figcaption className={styles.caption}>
        {caption !== undefined ? <span>{caption}</span> : null}
        <span className={styles.source}>Real Silo screen · synthetic company and data</span>
      </figcaption>
    </figure>
  );
}
