import { NextRequest, NextResponse } from 'next/server';
import { isAppRequest } from '@/lib/sameOrigin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST { key } checks the user's own Gemini API key with Google and returns the image models it can use
 * (Nano Banana: Gemini models that make images through generateContent). The key is only passed on to Google,
 * never stored or logged here.
 */
export async function POST(req: NextRequest) {
  if (!isAppRequest(req)) return NextResponse.json({ error: 'Ditolak.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  // older keys are "AIza…", newer ones "AQ.…" (with dots)
  if (!/^[\w.-]{20,200}$/.test(key)) return NextResponse.json({ error: 'Format API key tidak valid.' }, { status: 400 });
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg: string = data?.error?.message ?? `HTTP ${res.status}`;
      const invalid = res.status === 400 || res.status === 401 || res.status === 403;
      return NextResponse.json({ error: invalid ? `API key ditolak Google: ${msg}` : `Google menjawab: ${msg}` }, { status: 502 });
    }
    const models = ((data?.models ?? []) as { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[])
      .filter((m) => /image/i.test(m.name ?? '') && m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => ({ id: (m.name ?? '').replace(/^models\//, ''), name: m.displayName ?? m.name ?? '' }));
    return NextResponse.json({ ok: true, models });
  } catch (err: any) {
    const offline = err?.name === 'TimeoutError' || err?.name === 'AbortError' || /fetch failed|ENOTFOUND|ECONN/i.test(String(err?.message));
    return NextResponse.json(
      { error: offline ? 'Tidak bisa menghubungi Google. Periksa koneksi internet.' : err?.message || 'Tes gagal.' },
      { status: 502 }
    );
  }
}
