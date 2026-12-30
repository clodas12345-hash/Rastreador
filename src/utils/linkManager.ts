import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { PUBLIC_APP_URL } from '../config';

export interface ActiveLinkRegistration {
  targetId: string;
  imei?: string;
  token: string;
}

export interface ActiveLinkRecord {
  token: string;
  imei?: string;
  updatedAt: number;
}

export function resolveLinkApiBase(): string {
  if (typeof window === 'undefined') return PUBLIC_APP_URL.replace(/\/+$/, '');
  const host = window.location.hostname;
  if (
    Capacitor.isNativePlatform() ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    window.location.protocol === 'file:'
  ) {
    return PUBLIC_APP_URL.replace(/\/+$/, '');
  }
  return '';
}

export async function fetchActiveLinks(): Promise<Record<string, ActiveLinkRecord>> {
  if (!Capacitor.isNativePlatform()) {
    return {};
  }
  const url = `${resolveLinkApiBase()}/api/links/active`;
  try {
    const res = await CapacitorHttp.get({
      url,
      connectTimeout: 4000,
      readTimeout: 4000
    });
    if (res.status >= 200 && res.status < 300 && res.data?.links) {
      return res.data.links;
    }
  } catch {}
  return {};
}

export async function registerActiveLinks(
  links: ActiveLinkRegistration[],
  options?: { onlyIfMissing?: boolean }
): Promise<Record<string, ActiveLinkRecord> | null> {
  if (!Capacitor.isNativePlatform() || !links || links.length === 0) return null;
  const url = `${resolveLinkApiBase()}/api/links/register`;
  const body = {
    links,
    onlyIfMissing: Boolean(options?.onlyIfMissing)
  };

  try {
    const res = await CapacitorHttp.post({
      url,
      headers: { 'Content-Type': 'application/json' },
      data: body,
      connectTimeout: 5000,
      readTimeout: 5000
    });
    if (res.status >= 200 && res.status < 300) {
      return res.data?.links || null;
    }
  } catch {}
  return null;
}

export async function validateActiveLink(params: {
  targetId: string;
  imei?: string;
  token: string;
}): Promise<{ valid: boolean; reason: string }> {
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const isDevPreviewHost = host.startsWith('ais-dev-') || host === 'localhost' || host === '127.0.0.1';
  if (!Capacitor.isNativePlatform() && isDevPreviewHost) {
    return { valid: false, reason: 'preview_offline' };
  }
  const qs = new URLSearchParams({
    targetId: params.targetId || '',
    imei: params.imei || '',
    token: params.token || ''
  });
  const url = `${resolveLinkApiBase()}/api/links/validate?${qs.toString()}`;

  try {
    const res = await CapacitorHttp.get({
      url,
      connectTimeout: 4000,
      readTimeout: 4000
    });
    if (res.status >= 200 && res.status < 300 && typeof res.data?.valid === 'boolean') {
      return { valid: res.data.valid, reason: String(res.data.reason || 'ok') };
    }
  } catch {}
  return { valid: false, reason: 'network_error' };
}
