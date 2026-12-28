/*
 * Image optimization pipeline.
 *
 * Generates responsive WebP variants with sharp:
 *   sm ~480w, md ~960w, lg ~1600w (quality 80, aspect preserved, EXIF
 *   auto-rotated, metadata stripped, never enlarged).
 *
 * A tier is skipped when the oriented source width is not larger than the
 * target width, so a 700px-wide original gets `sm` only and a 400px-wide
 * original gets no variants at all (the original stays the best source).
 *
 * Processing is best-effort: any sharp failure returns the metadata that was
 * determined so far and the caller keeps the original upload working.
 */
import sharp from "sharp";

export const VARIANT_TIERS = Object.freeze(["sm", "md", "lg"]);
export const VARIANT_WIDTHS = Object.freeze({ sm: 480, md: 960, lg: 1600 });
export const VARIANT_QUALITY = 80;

const SHARP_INPUT_OPTS = { failOn: "none", animated: false, sequentialRead: true };

async function probe(buffer, fallbackWidth, fallbackHeight) {
  let width = Number(fallbackWidth) || 0;
  let height = Number(fallbackHeight) || 0;
  try {
    const meta = await sharp(buffer, SHARP_INPUT_OPTS).metadata();
    if (meta.width && meta.height) {
      width = meta.width;
      height = meta.height;
      if (meta.orientation && meta.orientation >= 5 && meta.orientation <= 8) {
        [width, height] = [height, width];
      }
    }
  } catch {
    /* unreadable by sharp: keep sniffed dimensions */
  }
  return { width, height };
}

async function dominantColorFor(buffer) {
  try {
    const { data, info } = await sharp(buffer, SHARP_INPUT_OPTS)
      .rotate()
      .flatten({ background: "#000000" })
      .resize(1, 1, { fit: "cover" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (!data || data.length < 3 || info.channels < 3) return undefined;
    const hex = [data[0], data[1], data[2]].map((n) => n.toString(16).padStart(2, "0")).join("");
    return `#${hex}`;
  } catch {
    return undefined;
  }
}

/*
 * Process an already-validated image buffer.
 *
 * Returns:
 *   {
 *     width, height, bytes, dominantColor?,
 *     variants: { sm?: { buffer, width, height, bytes }, ... },
 *     errors: string[],
 *   }
 *
 * `variants` buffers are written by the storage layer; a failed tier is simply
 * omitted so partial success is preserved.
 */
export async function processImage(buffer, { width: sniffWidth, height: sniffHeight } = {}) {
  const bytes = Buffer.isBuffer(buffer) ? buffer.length : 0;
  const probeDims = await probe(buffer, sniffWidth, sniffHeight);
  const sourceWidth = probeDims.width;
  const sourceHeight = probeDims.height;
  const variants = {};
  const errors = [];

  for (const tier of VARIANT_TIERS) {
    const target = VARIANT_WIDTHS[tier];
    if (sourceWidth > 0 && sourceWidth <= target) continue;
    try {
      const { data, info } = await sharp(buffer, SHARP_INPUT_OPTS)
        .rotate()
        .resize({ width: target, withoutEnlargement: true })
        .webp({ quality: VARIANT_QUALITY, effort: 4 })
        .toBuffer({ resolveWithObject: true });
      if (!data || !data.length || !info.width || !info.height) {
        errors.push(`${tier}: empty output`);
        continue;
      }
      variants[tier] = {
        buffer: data,
        width: info.width,
        height: info.height,
        bytes: info.size ?? data.length,
      };
    } catch (err) {
      errors.push(`${tier}: ${err && err.message ? err.message : "sharp error"}`);
    }
  }

  const dominantColor = await dominantColorFor(buffer);

  return {
    width: sourceWidth || undefined,
    height: sourceHeight || undefined,
    bytes,
    ...(dominantColor ? { dominantColor } : {}),
    variants,
    errors,
  };
}
