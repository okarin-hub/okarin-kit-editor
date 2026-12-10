/**
 * "Photo -> kit (AI)": a jersey photo turned into a PES 2021 kit texture by a Nano Banana model (Gemini API, the
 * user's own key). The model gets a layout guide drawn here from the app's own part shapes, the photos and the prompt.
 */
import { PES_2021_PARTS } from '@/constants/pes2021Parts';
import { partPolygons, tracePolygons } from '@/utils/partShape';
import { getGeminiKey } from '@/utils/uiPrefs';

/** Models tried first when the key can use them (fast and 2K first). */
export const AI_MODEL_ORDER = ['gemini-3.1-flash-image', 'gemini-3-pro-image', 'gemini-2.5-flash-image'];

export const AI_KIT_PROMPT = `Make a game texture for a football kit in PES 2021 (Pro Evolution Soccer 2021).
One attached image is the UV layout guide of the texture: a black square where every grey shape with a white outline is
one piece of the kit, named by its label. The other image(s) are photos of a real football jersey (front, and back if
there is one).
Paint the result into a square image laid out exactly like the guide.
Paint the jersey's design into the layout: fill every piece with the colours, pattern, stripes, collar and cuff trims,
sleeve design, sponsor, club crest and maker logo seen in the photos, each where it sits on the real shirt.
Keep the position, size and outline of every piece exactly as in the guide, so the texture fits the 3D model.
The "Shirt Back" piece is stored upside down (hem at the top, neck at the bottom). Sleeve pieces lie on their side.
Shorts and socks: use the kit's colours when the photos do not show them.
The result must be a flat, evenly lit print: no folds, wrinkles, shadows, highlights, fabric texture or perspective,
no background around the pieces (keep it black), no labels, guide lines, captions or watermarks of any kind.
Return one square image of the whole texture.`;

/** The layout guide sent with the photos: the kit pieces in grey with their names, on black (the app's own shapes). */
export function layoutGuide(size = 1024): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.scale(size / 1024, size / 1024);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 1024, 1024);
  PES_2021_PARTS.forEach((p) => {
    g.beginPath();
    tracePolygons(g, partPolygons(p));
    g.fillStyle = '#8a8a8a';
    g.fill('evenodd');
    g.strokeStyle = '#ffffff';
    g.lineWidth = 2;
    g.stroke();
    const b = p.bounds;
    g.fillStyle = '#ffffff';
    g.font = 'bold 13px Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(p.id === 'back' ? `${p.name} (upside down)` : p.name, b.x + b.width / 2, b.y + b.height / 2, b.width - 4);
  });
  return c;
}

/** A picture as base64 JPEG / PNG for the request, its long side at most `max` px. */
export function encodeImage(src: CanvasImageSource & { width: number; height: number }, max = 1536, mime: 'image/jpeg' | 'image/png' = 'image/jpeg') {
  const w = (src as HTMLImageElement).naturalWidth || src.width;
  const h = (src as HTMLImageElement).naturalHeight || src.height;
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
  return { mime, data: c.toDataURL(mime, 0.92).split(',')[1] };
}

/** The image models the saved key can use, best first; throws with a readable message. */
export async function aiModels(): Promise<{ id: string; name: string }[]> {
  const key = getGeminiKey();
  if (!key) throw new Error('Isi API key Nano Banana dulu di Edit → Pengaturan.');
  const res = await fetch('/api/gemini/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Daftar model gagal dibaca.');
  const rank = (id: string) => {
    const i = AI_MODEL_ORDER.indexOf(id);
    return i < 0 ? 99 : i;
  };
  return (data.models as { id: string; name: string }[]).sort((a, b) => rank(a.id) - rank(b.id));
}

/** The whole prompt: the base instructions and the user's own wishes. */
export const aiPrompt = (extra: string) =>
  extra.trim() ? `${AI_KIT_PROMPT}\n\nExtra instructions from the user (they come first when they differ):\n${extra.trim()}` : AI_KIT_PROMPT;

/** A picture from the model (or pasted from the Gemini app) as the kit texture: a 2048 px square PNG data URL
 *  (stretched only if it is not square). */
export async function toKitTexture(src: string): Promise<string> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = c.height = 2048;
  c.getContext('2d')!.drawImage(img, 0, 0, 2048, 2048);
  return c.toDataURL('image/png');
}

/** Saves the layout guide as a PNG (to attach in the Gemini app). */
export function downloadLayoutGuide(): void {
  layoutGuide().toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'panduan-layout-pes2021.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }, 'image/png');
}

/** Asks the model for the kit texture; returns it as a 2048 px square PNG data URL. */
export async function generateAiKit(model: string, extra: string, front: HTMLImageElement, back: HTMLImageElement | null): Promise<string> {
  const key = getGeminiKey();
  if (!key) throw new Error('Isi API key Nano Banana dulu di Edit → Pengaturan.');
  const images = [encodeImage(layoutGuide(), 1024, 'image/png'), encodeImage(front), ...(back ? [encodeImage(back)] : [])];
  const res = await fetch('/api/gemini/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, model, prompt: aiPrompt(extra), images }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.image) throw new Error(data.error || 'Gagal membuat gambar.');
  return toKitTexture(data.image);
}
