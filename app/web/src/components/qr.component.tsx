'use client';

// A QR code for a phone to scan (the UI walkthrough: adding an authenticator app offered only a
// 32-character key to type). Drawn here, from the value, as an SVG of the code's dark squares:
// nothing leaves the browser, so it suits a secret such as an authenticator's key.

import qrcode from 'qrcode-generator';
import { useMemo } from 'react';
import styles from './qr.component.module.css';

export function QrCode({ value, label }: { value: string; label: string }) {
  const path = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(value);
    code.make();
    const n = code.getModuleCount();
    let d = '';
    for (let row = 0; row < n; row += 1) {
      for (let col = 0; col < n; col += 1) if (code.isDark(row, col)) d += `M${col + 4},${row + 4}h1v1h-1z`;
    }
    return { d, size: n + 8 };
  }, [value]);
  return (
    <svg className={styles.qr} viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={path.size} height={path.size} className={styles.light} />
      <path d={path.d} className={styles.dark} />
    </svg>
  );
}
