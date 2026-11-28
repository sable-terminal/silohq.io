'use client';

// Web Push in this browser (D309): whether it can, what it was allowed, and its subscription,
// registered with Silo as one of the person's devices. The service worker (public/sw.js) shows
// what arrives. On iPhone and iPad a web app receives push only once it is added to the Home
// Screen and opened from there.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '../data/query.data.ts';

export type WebPushState =
  | { kind: 'unsupported' }
  | { kind: 'install_first' }
  | { kind: 'blocked' }
  | { kind: 'off' }
  | { kind: 'on'; subscription: PushSubscription };

const supported = (): boolean => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** iOS and iPadOS: push reaches a web app only from the Home Screen. */
const needsInstall = (): boolean => {
  if (typeof window === 'undefined') return false;
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return apple && !standalone;
};

export const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64url.length / 4) * 4, '='));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** A short name for this browser, so the person can tell their devices apart. Never sent anything more. */
export function browserLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const system = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone'
    : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'this device';
  return `${browser} on ${system}`;
}

/** The subscription as Silo registers it. */
export function registration(subscription: PushSubscription): { platform: 'web'; token: string; keys: { p256dh: string; auth: string }; label: string } {
  const json = subscription.toJSON();
  return { platform: 'web', token: subscription.endpoint, keys: { p256dh: json.keys?.['p256dh'] ?? '', auth: json.keys?.['auth'] ?? '' }, label: browserLabel() };
}

export function useWebPush() {
  const [state, setState] = useState<WebPushState | undefined>(undefined);
  const refresh = useCallback(async () => {
    if (!supported()) return setState({ kind: needsInstall() ? 'install_first' : 'unsupported' });
    if (Notification.permission === 'denied') return setState({ kind: 'blocked' });
    const worker = await navigator.serviceWorker.getRegistration('/');
    const subscription = await worker?.pushManager.getSubscription();
    setState(subscription === null || subscription === undefined ? { kind: needsInstall() ? 'install_first' : 'off' } : { kind: 'on', subscription });
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Asks to show notifications, subscribes with the cell's key, and gives back the subscription to register. */
  const subscribe = useCallback(async (publicKey: string): Promise<PushSubscription | 'blocked'> => {
    const worker = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (await Notification.requestPermission() !== 'granted') {
      await refresh();
      return 'blocked';
    }
    await navigator.serviceWorker.ready;
    const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    await refresh();
    return subscription;
  }, [refresh]);

  const unsubscribe = useCallback(async () => {
    const worker = await navigator.serviceWorker.getRegistration('/');
    await (await worker?.pushManager.getSubscription())?.unsubscribe();
    await refresh();
  }, [refresh]);

  return { state, subscribe, unsubscribe, refresh };
}

/**
 * Once a session, where this browser was allowed notifications and holds a subscription: tells
 * Silo again (registering a live subscription again changes nothing), so a subscription the
 * browser renewed is the one Silo sends to.
 */
export function useWebPushSync(): void {
  const register = useMutation('registerPushDevice', { refresh: false });
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !supported() || Notification.permission !== 'granted') return;
    done.current = true;
    try {
      if (sessionStorage.getItem('silo.push.synced') === '1') return;
    } catch {
      // No session storage: register again, which changes nothing.
    }
    void (async () => {
      const worker = await navigator.serviceWorker.getRegistration('/');
      const subscription = await worker?.pushManager.getSubscription();
      if (subscription === null || subscription === undefined) return;
      const outcome = await register.run({ body: registration(subscription) });
      if (outcome.ok) {
        try {
          sessionStorage.setItem('silo.push.synced', '1');
        } catch {
          // Nothing to remember it in.
        }
      }
    })();
  }, [register]);
}
