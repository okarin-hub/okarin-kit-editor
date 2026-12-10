import { NextRequest, NextResponse } from 'next/server';
import { isAppRequest } from '@/lib/sameOrigin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_IMAGES = 4;
const MAX_BYTES = 24 * 1024 * 1024;

/**
 * POST { key, model, prompt, images: [{ mime, data }] } asks a Nano Banana model (Gemini, generateContent) for one
 * square image and returns it as { image: dataURL }. The key, prompt and pictures go to Google only; nothing is stored
 * or logged here.
 */
export async function POST(req: NextRequest) {
  if (!isAppRequest(req)) return NextResponse.json({ error: 'Ditolak.' }, { status: 403 });
  const body = await req.json().catch(() => null);
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  const model = typeof body?.model === 'string' ? body.model.trim() : '';
  const prompt = typeof body?.prompt === 'string' ? body.prompt.slice(0, 8000) : '';
  const images: { mime: string; data: string }[] = Array.isArray(body?.images) ? body.images : [];
  if (!/^[\w.-]{20,200}$/.test(key)) return NextResponse.json({ error: 'API key belum diisi atau formatnya tidak valid (Pengaturan).' }, { status: 400 });
  if (!/^[\w.-]{3,80}$/.test(model)) return NextResponse.json({ error: 'Model tidak valid.' }, { status: 400 });
  if (
    !prompt ||
    images.length > MAX_IMAGES ||
    !images.every((im) => /^image\/(png|jpeg|webp)$/.test(im?.mime) && typeof im.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(im.data)) ||
    images.reduce((n, im) => n + im.data.length, 0) > MAX_BYTES
  ) {
    return NextResponse.json({ error: 'Permintaan tidak valid (foto terlalu besar atau terlalu banyak).' }, { status: 400 });
  }
  // the 2K size option exists on the Gemini 3 image models only
  const imageConfig: Record<string, string> = { aspectRatio: '1:1', ...(/^gemini-3/.test(model) ? { imageSize: '2K' } : {}) };
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }, ...images.map((im) => ({ inlineData: { mimeType: im.mime, data: im.data } }))] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig },
      }),
      signal: AbortSignal.timeout(180000),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg: string = data?.error?.message ?? `HTTP ${res.status}`;
      const quota = res.status === 429 || /quota|billing/i.test(msg);
      return NextResponse.json(
        {
          error: quota
            ? `Kuota habis atau billing belum aktif untuk model ini (Google: ${msg}). Aktifkan billing di Google AI Studio, atau coba model lain.`
            : `Google menolak permintaan: ${msg}`,
        },
        { status: 502 }
      );
    }
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const img = parts.find((p) => p?.inlineData?.data || p?.inline_data?.data);
    const inline = img?.inlineData ?? img?.inline_data;
    const text = parts.map((p) => p?.text).filter(Boolean).join(' ').slice(0, 500);
    if (!inline) {
      const reason = data?.candidates?.[0]?.finishReason ?? data?.promptFeedback?.blockReason;
      return NextResponse.json({ error: `Tidak ada gambar dari model${reason ? ` (${reason})` : ''}${text ? `: ${text}` : '.'}` }, { status: 502 });
    }
    return NextResponse.json({ image: `data:${inline.mimeType ?? inline.mime_type ?? 'image/png'};base64,${inline.data}`, text });
  } catch (err: any) {
    const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const offline = /fetch failed|ENOTFOUND|ECONN/i.test(String(err?.message));
    return NextResponse.json(
      {
        error: timeout
          ? 'Model terlalu lama menjawab (lebih dari 3 menit). Coba lagi.'
          : offline
            ? 'Tidak bisa menghubungi Google. Periksa koneksi internet.'
            : err?.message || 'Gagal membuat gambar.',
      },
      { status: 502 }
    );
  }
}
