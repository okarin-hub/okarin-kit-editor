import {
  KitPartId,
  KitPartConfig,
  KitPartDefinition,
  KitGraphicItem,
  FabricConfig,
  FabricTextureType,
  BaseTexture,
  TemplateBundle,
} from '@/types/kit';
import { drawPatternLayersForPart, patternsUnderLayers } from '@/utils/patternRenderer';
import { drawTemplateForPart, eraseMaskOf } from '@/utils/templateRenderer';
import { drawCreditText } from '@/utils/creditRenderer';
import { partPolygons, pointInPolygons, tracePolygons } from '@/utils/partShape';
import { drawFabricForPart } from '@/utils/fabricRenderer';
import { getStyledLogo } from '@/utils/logoStyle';
import { drawTextItem } from '@/utils/textItem';
import { getCachedImage, preloadImage } from '@/utils/imageCache';
import { drawPlayerMarkings, MarkingsView } from '@/utils/markingsLayout';
import {
  CANVAS_TEXTURE_SIZE,
  BACK_NECK_Y,
  getAccentRects,
  DEFAULT_BACKGROUND_COLOR,
  partsForSleeveShape,
} from '@/constants/pes2021Parts';

// Shared image cache (also used by the pattern renderer); re-exported for existing imports
export { preloadImage };

/**
 * Pure 2D Canvas Kit Texture Generator
 * Generates exact unzoomed 1024x1024 (or 2048x2048) texture map for 3D model & game export.
 * Completely immune to Konva viewport transforms, zoom, or UI overlays.
 */
export function renderKitCanvas(
  partsConfig: Record<KitPartId, KitPartConfig>,
  graphicItems: KitGraphicItem[],
  markings?: MarkingsView,
  includeMarkings = true,
  resolution = 1024,
  fabricConfig?: FabricConfig,
  baseTexture?: BaseTexture | null,
  patternMask?: string | null,
  templateBundle?: TemplateBundle | null
): HTMLCanvasElement | null {
  if (typeof window === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = resolution;
  canvas.height = resolution;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const scaleRatio = resolution / CANVAS_TEXTURE_SIZE;
  const shapeParts = partsForSleeveShape(templateBundle?.state.sleeveShape);

  // Everything below the logos/markings. `withPatterns = false` renders the same scene without
  // part patterns; it is used to reveal the base where the pattern mask was painted.
  const paintLayers = (c: CanvasRenderingContext2D, withPatterns: boolean) => {
    // 1. Fill base dark texture background
    c.fillStyle = templateBundle?.state.background || DEFAULT_BACKGROUND_COLOR;
    c.fillRect(0, 0, resolution, resolution);


    // 2. Render each PES 2021 Part
    const baseImg =
      baseTexture && baseTexture.src ? getCachedImage(baseTexture.src) : undefined;
    const baseReady = !!(baseImg && baseImg.complete && baseImg.naturalWidth > 0);
    const replaceMode = !!baseTexture && baseTexture.mode === 'replace';

    if (baseTexture && !baseReady) preloadImage(baseTexture.src);

    // Imported design replaces the generated parts completely
    if (replaceMode && baseReady) {
      c.drawImage(baseImg!, 0, 0, resolution, resolution);
    }

    // With an imported design the part colours are not painted, but patterns, stripes
    // and cuffs still draw on top of the image.
    const overImport = replaceMode && baseReady;

    // Same order as the 2D canvas: one step at a time over all parts. Painting part by part would let a later part's
    // base colour cover what an earlier part already drew where the two touch (a line across a layer crossing them).
    const eachPart = (clip: boolean, draw: (part: KitPartDefinition, config: KitPartConfig) => void) =>
      shapeParts.renderOrder.forEach((part) => {
        const config = partsConfig[part.id];
        if (!config || !config.visible) return;
        c.save();
        if (scaleRatio !== 1) c.scale(scaleRatio, scaleRatio);
        if (clip) {
          // Clip to the part's shape so patterns and sashes never spill onto other pieces
          c.beginPath();
          tracePolygons(c, partPolygons(part));
          c.clip();
        }
        draw(part, config);
        c.restore();
      });
    // Base colour is skipped when an imported design is the base, unless the user stacks it on top
    const paintsBase = (config: KitPartConfig) => !overImport || !!config.overDesign;

    // A few px of colour bleed past the edge of shaped pieces, under everything, so the 3D model never shows a dark fringe
    eachPart(false, (part, config) => {
      if (!part.outline || !paintsBase(config)) return;
      if (overImport) c.globalAlpha = config.overDesignOpacity ?? 1;
      c.strokeStyle = config.color;
      c.lineWidth = 4;
      c.lineJoin = 'round';
      c.beginPath();
      tracePolygons(c, part.outline);
      c.stroke();
    });

    eachPart(false, (part, config) => {
      if (!paintsBase(config)) return;
      c.save();
      if (overImport) c.globalAlpha = config.overDesignOpacity ?? 1;
      c.fillStyle = config.color;
      if (part.outline) {
        c.beginPath();
        tracePolygons(c, part.outline);
        c.fill();
      } else {
        part.regions.forEach((r) => c.fillRect(r.x, r.y, r.width, r.height));
      }
      c.restore();
      // template layers that are part of the base (a PSD's Base layer) go under the patterns
      if (templateBundle) drawTemplateForPart(c, part, templateBundle.def, templateBundle.state, config.color, 'base', withPatterns);
    });

    // Pattern (shared renderer keeps 2D editor, 3D and export identical)
    // (patterns placed above a template layer are drawn with the template layers)
    if (withPatterns)
      eachPart(true, (part) =>
        drawPatternLayersForPart(c, part, patternsUnderLayers(templateBundle?.state.patterns, templateBundle?.def.zones.map((z) => z.id) ?? []))
      );

    // Cuff / hem / collar accent striping
    eachPart(true, (part, config) => {
      if (config.cuffStripeEnabled && config.cuffStripeVisible !== false && config.cuffStripeColor) {
        c.fillStyle = config.cuffStripeColor;
        getAccentRects(part.id, config.cuffStripeWidth || 14).forEach((r) => c.fillRect(r.x, r.y, r.width, r.height));
      }
      if (part.id === 'credit') drawCreditText(c, part.bounds, config);
    });

    // Template zones (collar trim, side panels, cuffs ...) and seam / stitch lines
    // (where the eraser brush painted, withPatterns = false, the imported PSD / PNG layers are left out too)
    if (templateBundle)
      eachPart(false, (part, config) =>
        drawTemplateForPart(c, part, templateBundle.def, templateBundle.state, config.color, 'top', withPatterns)
      );

    // Fabric texture on top of the colours, patterns and zones (and of an imported design), so it is never covered
    eachPart(true, (part) => drawFabricForPart(c, part, fabricConfig));

    // Imported design drawn over the parts (e.g. to trace or blend)
    if (baseTexture && baseTexture.mode === 'overlay' && baseReady) {
      c.save();
      c.globalAlpha = baseTexture.opacity;
      c.drawImage(baseImg!, 0, 0, resolution, resolution);
      c.restore();
    }
  };

  paintLayers(ctx, true);

  // Pattern eraser mask: where it is painted, show the scene without patterns instead
  if (patternMask) {
    const maskImg = getCachedImage(patternMask);
    if (maskImg && maskImg.complete && maskImg.naturalWidth > 0) {
      const layer = document.createElement('canvas');
      layer.width = resolution;
      layer.height = resolution;
      const lctx = layer.getContext('2d');
      if (lctx) {
        paintLayers(lctx, false);
        lctx.globalCompositeOperation = 'destination-in';
        lctx.drawImage(maskImg, 0, 0, resolution, resolution);
        ctx.drawImage(layer, 0, 0);
      }
    } else {
      preloadImage(patternMask);
    }
  }

  // 3. Render Graphic Items (Logos, Crest, Sponsor, Text)
  drawGraphicItems(ctx, graphicItems, resolution, shapeParts);

  // 4. Player markings, placed from the kitserver config values
  if (markings && markings.showPreview && includeMarkings) {
    ctx.save();
    if (scaleRatio !== 1) ctx.scale(scaleRatio, scaleRatio);
    drawPlayerMarkings(ctx, markings);
    ctx.restore();
  }

  return canvas;
}

/** Size of a logo's eraser mask (PNG), stretched over the logo's box plus a margin for its outline. */
export const LOGO_MASK_SIZE = 1024;

/** Texture-space matrix of a logo's eraser mask: it covers the logo's box and a margin, and follows its move / turn / size. */
export function logoMaskMatrix(item: KitGraphicItem): DOMMatrix {
  const m = Math.max(item.width, item.height) * 0.25;
  return new DOMMatrix()
    .translate(item.x + item.width / 2, item.y + item.height / 2)
    .rotate(item.rotation || 0)
    .translate(-item.width / 2 - m, -item.height / 2 - m)
    .scale((item.width + 2 * m) / LOGO_MASK_SIZE, (item.height + 2 * m) / LOGO_MASK_SIZE);
}

/**
 * Logos and texts, in list order (first = bottom), with blend modes, clipping and eraser masks. `resolution` is the
 * size of the texture `ctx` draws in device pixels (scratch layers are that size, drawn at 0,0 in ctx's space).
 */
export function drawGraphicItems(
  ctx: CanvasRenderingContext2D,
  graphicItems: KitGraphicItem[],
  resolution: number,
  shapeParts: ReturnType<typeof partsForSleeveShape>
): void {
  const scaleRatio = resolution / CANVAS_TEXTURE_SIZE;
  const drawItem = (ctx: CanvasRenderingContext2D, item: KitGraphicItem) => {
    ctx.save();
    if (scaleRatio !== 1) {
      ctx.scale(scaleRatio, scaleRatio);
    }

    // Clip to the part's regions so graphics never bleed onto neighbouring pieces
    const partDef = logoPartAt(item.partId, item.x + item.width / 2, item.y + item.height / 2, shapeParts);
    if (partDef) {
      ctx.beginPath();
      tracePolygons(ctx, partPolygons(partDef));
      ctx.clip();
    }

    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;

    ctx.translate(cx, cy);
    if (item.rotation) {
      ctx.rotate((item.rotation * Math.PI) / 180);
    }
    ctx.globalAlpha = item.opacity ?? 1;

    if (item.type === 'image' && item.src) {
      const cached = getCachedImage(item.src);
      if (cached && cached.complete && cached.naturalWidth > 0) {
        // recolour / gradient / outline are baked into a bitmap at the output resolution
        const styled = getStyledLogo(cached, item, scaleRatio);
        if (styled) {
          ctx.drawImage(
            styled.canvas,
            -item.width / 2 - styled.pad,
            -item.height / 2 - styled.pad,
            styled.canvas.width / scaleRatio,
            styled.canvas.height / scaleRatio
          );
        } else {
          ctx.drawImage(
            cached,
            -item.width / 2,
            -item.height / 2,
            item.width,
            item.height
          );
        }
      } else {
        // Preload for next tick
        preloadImage(item.src);
      }
    } else if (item.type === 'text' && item.text) {
      drawTextItem(ctx, item);
    }

    ctx.restore();
  };
  // with its eraser mask (painted = hidden) applied, the mask moving / turning / scaling with the logo
  const drawMasked = (ctx: CanvasRenderingContext2D, item: KitGraphicItem) => {
    const mask = eraseMaskOf(item.id, item.erase);
    if (!mask) return drawItem(ctx, item);
    const lg = scratch();
    drawItem(lg, item);
    lg.setTransform(new DOMMatrix().scale(scaleRatio).multiply(logoMaskMatrix(item)));
    lg.globalCompositeOperation = 'destination-out';
    lg.drawImage(mask, 0, 0, LOGO_MASK_SIZE, LOGO_MASK_SIZE);
    ctx.drawImage(lg.canvas, 0, 0);
  };
  const scratch = () => {
    const c = document.createElement('canvas');
    c.width = c.height = resolution;
    return c.getContext('2d')!;
  };
  graphicItems.forEach((item, i) => {
    if (item.visible === false) return;
    const base = item.clip ? logoClipBase(graphicItems, i) : undefined;
    ctx.save();
    if (item.blend) ctx.globalCompositeOperation = item.blend;
    if (!base) drawMasked(ctx, item);
    else if (base.visible !== false) {
      // clipped: only where the logo below it has pixels, like a Photoshop clipping mask
      const lg = scratch();
      drawMasked(lg, item);
      lg.globalCompositeOperation = 'destination-in';
      const b = scratch();
      drawMasked(b, base);
      lg.drawImage(b.canvas, 0, 0);
      ctx.drawImage(lg.canvas, 0, 0);
    }
    ctx.restore();
  });
}

/**
 * The part a logo is drawn in (clipped to): the one under its centre, its own part first. A logo dragged from the
 * chest onto the shorts must follow it, not stay clipped to the chest.
 */
export function logoPartAt(
  partId: KitPartId,
  cx: number,
  cy: number,
  shapeParts: ReturnType<typeof partsForSleeveShape>
): KitPartDefinition | undefined {
  const own = shapeParts.map[partId];
  if (own && pointInPolygons(partPolygons(own), cx, cy)) return own;
  return [...shapeParts.renderOrder].reverse().find((p) => pointInPolygons(partPolygons(p), cx, cy)) ?? own;
}

/** The logo a clipped logo is clipped to: the nearest one under it (earlier in the list) that is not clipped itself. */
export function logoClipBase(items: KitGraphicItem[], index: number): KitGraphicItem | undefined {
  for (let k = index - 1; k >= 0; k--) if (!items[k].clip) return items[k];
  return undefined;
}

/** Same as renderKitCanvas but returns a PNG data URL ('' when unavailable). */
export function generateKitTexture(
  partsConfig: Record<KitPartId, KitPartConfig>,
  graphicItems: KitGraphicItem[],
  markings?: MarkingsView,
  includeMarkings = true,
  resolution = 1024,
  fabricConfig?: FabricConfig,
  baseTexture?: BaseTexture | null,
  patternMask?: string | null,
  templateBundle?: TemplateBundle | null
): string {
  const canvas = renderKitCanvas(
    partsConfig,
    graphicItems,
    markings,
    includeMarkings,
    resolution,
    fabricConfig,
    baseTexture,
    patternMask,
    templateBundle
  );
  return canvas ? canvas.toDataURL('image/png') : '';
}

function loadDataUrl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gagal memuat tekstur untuk showcase card'));
    img.src = src;
  });
}

/**
 * Showcase Card: a shareable 1600x900 mockup image (front, back, full texture + color palette).
 */
export async function generateShowcaseCard(
  partsConfig: Record<KitPartId, KitPartConfig>,
  graphicItems: KitGraphicItem[],
  markings: MarkingsView | undefined,
  fabricConfig: FabricConfig | undefined,
  title: string,
  baseTexture?: BaseTexture | null,
  patternMask?: string | null,
  templateBundle?: TemplateBundle | null
): Promise<string> {
  if (typeof window === 'undefined') return '';

  // Make sure every logo is decoded before the synchronous texture render
  await Promise.all(graphicItems.filter((g) => g.src).map((g) => preloadImage(g.src!)));
  if (baseTexture) await preloadImage(baseTexture.src);
  if (patternMask) await preloadImage(patternMask);
  if (templateBundle)
    await Promise.all(Object.values(templateBundle.state.zones).flatMap((zs) => (zs.erase ? [preloadImage(zs.erase)] : [])));

  const texSize = 2048;
  const texUrl = generateKitTexture(
    partsConfig,
    graphicItems,
    markings,
    true,
    texSize,
    fabricConfig,
    baseTexture,
    patternMask,
    templateBundle
  );
  if (!texUrl) return '';
  const tex = await loadDataUrl(texUrl);
  const k = texSize / CANVAS_TEXTURE_SIZE;

  const W = 1600;
  const H = 900;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b0e14');
  bg.addColorStop(1, '#1a2030');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 40px system-ui, Arial, sans-serif';
  ctx.fillText(title, 60, 80);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '18px system-ui, Arial, sans-serif';
  ctx.fillText('PES 2021 Kit  ·  Okarin Kit Editor', 60, 110);

  const panel = (x: number, y: number, w: number, h: number, label: string) => {
    ctx.fillStyle = '#111318';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - 12, y - 12, w + 24, h + 24, 14);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.font = 'bold 13px system-ui, Arial, sans-serif';
    ctx.fillText(label, x, y + h + 40);
  };

  // Crops are taken from the UV texture. The back panel is stored upside-down in the PES
  // template, so it is rotated 180° here to read like the real shirt.
  const s = 1.1;
  const crop = (
    sx: number, sy: number, sw: number, sh: number,
    dx: number, dy: number, rotate180 = false
  ) => {
    ctx.save();
    if (rotate180) {
      ctx.translate(dx + sw * s, dy + sh * s);
      ctx.rotate(Math.PI);
      ctx.drawImage(tex, sx * k, sy * k, sw * k, sh * k, 0, 0, sw * s, sh * s);
    } else {
      ctx.drawImage(tex, sx * k, sy * k, sw * k, sh * k, dx, dy, sw * s, sh * s);
    }
    ctx.restore();
  };
  const py = 150;

  panel(60, py, 335 * s, 486 * s, 'DEPAN');
  crop(345, 452, 335, 486, 60, py);

  panel(470, py, 335 * s, BACK_NECK_Y * s, 'BELAKANG');
  crop(345, 0, 335, BACK_NECK_Y, 470, py, true);

  const full = 580;
  panel(960, py, full, full, 'TEKSTUR PES 2021 (UV)');
  ctx.drawImage(tex, 0, 0, texSize, texSize, 960, py, full, full);

  // Color palette
  const swatches: { label: string; color: string }[] = [
    { label: 'Baju', color: partsConfig.front.color },
    { label: 'Lengan', color: partsConfig.leftSleeve.color },
    { label: 'Celana', color: partsConfig.leftShorts.color },
    { label: 'Kaus Kaki', color: partsConfig.leftSock.color },
    { label: 'Kerah', color: partsConfig.collar.color },
    { label: 'Pola Baju', color: partsConfig.front.patternColor },
  ];
  const sy = 790;
  ctx.font = 'bold 13px system-ui, Arial, sans-serif';
  swatches.forEach((sw, i) => {
    const x = 60 + i * 150;
    ctx.fillStyle = sw.color;
    ctx.beginPath();
    ctx.roundRect(x, sy, 48, 48, 10);
    ctx.fill();
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(sw.label, x + 58, sy + 22);
    ctx.fillStyle = '#64748b';
    ctx.font = '12px ui-monospace, Consolas, monospace';
    ctx.fillText(sw.color.toUpperCase(), x + 58, sy + 40);
    ctx.font = 'bold 13px system-ui, Arial, sans-serif';
  });

  return canvas.toDataURL('image/png');
}
