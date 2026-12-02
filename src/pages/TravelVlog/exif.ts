/**
 * 极简 JPEG EXIF 读取：只取 GPS 坐标和拍摄时间。
 * 不引第三方库：照片在本地解析，不上传。
 */

export type PhotoMeta = {
  lat?: number;
  lng?: number;
  time?: Date;
};

type Endian = 'little' | 'big';

function readU16(view: DataView, offset: number, endian: Endian): number {
  return view.getUint16(offset, endian === 'little');
}

function readU32(view: DataView, offset: number, endian: Endian): number {
  return view.getUint32(offset, endian === 'little');
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const code = view.getUint8(offset + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readRationals(
  view: DataView,
  offset: number,
  count: number,
  endian: Endian,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = offset + i * 8;
    const numerator = readU32(view, base, endian);
    const denominator = readU32(view, base + 4, endian) || 1;
    out.push(numerator / denominator);
  }
  return out;
}

type IfdEntry = {
  tag: number;
  type: number;
  count: number;
  valueOffset: number;
};

function readIfd(view: DataView, offset: number, endian: Endian): IfdEntry[] {
  const count = readU16(view, offset, endian);
  const entries: IfdEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = offset + 2 + i * 12;
    if (base + 12 > view.byteLength) break;
    entries.push({
      tag: readU16(view, base, endian),
      type: readU16(view, base + 2, endian),
      count: readU32(view, base + 4, endian),
      valueOffset: base + 8,
    });
  }
  return entries;
}

/** 每种 TIFF 类型一个元素的字节数 */
const TYPE_SIZE: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

/**
 * 返回 entry 值的绝对字节偏移。
 * 小于 4 字节的值内联在 entry 的值槽里；否则值槽里是指向数据的偏移，
 * 而这个偏移是相对 TIFF 头起点的，必须加上 tiffStart 才是绝对地址。
 */
function valueBase(
  view: DataView,
  entry: IfdEntry,
  endian: Endian,
  tiffStart: number,
): number {
  const size = TYPE_SIZE[entry.type] ?? 1;
  if (entry.count * size <= 4) return entry.valueOffset;
  return tiffStart + readU32(view, entry.valueOffset, endian);
}

function dmsToDegree(dms: number[], ref: string): number {
  if (dms.length < 3) return Number.NaN;
  const [deg, min, sec] = dms;
  const sign = ref === 'S' || ref === 'W' ? -1 : 1;
  return sign * (deg + min / 60 + sec / 3600);
}

export function parseExif(buffer: ArrayBuffer): PhotoMeta {
  const view = new DataView(buffer);
  if (view.byteLength < 16) return {};
  if (view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return {};

  let tiffStart = -1;
  for (let i = 2; i < Math.min(view.byteLength - 16, 200000); i += 1) {
    if (
      view.getUint8(i) === 0x45 &&
      view.getUint8(i + 1) === 0x78 &&
      view.getUint8(i + 2) === 0x69 &&
      view.getUint8(i + 3) === 0x66 &&
      view.getUint8(i + 4) === 0
    ) {
      tiffStart = i + 6;
      break;
    }
  }
  if (tiffStart < 0) return {};

  const byteOrder = readU16(view, tiffStart, 'little');
  const endian: Endian = byteOrder === 0x4949 ? 'little' : 'big';
  if (readU16(view, tiffStart + 2, endian) !== 0x2a) return {};

  const meta: PhotoMeta = {};
  const ifd0Offset = readU32(view, tiffStart + 4, endian);
  const ifd0 = readIfd(view, tiffStart + ifd0Offset, endian);

  let exifOffset = 0;
  let gpsOffset = 0;
  for (const entry of ifd0) {
    if (entry.tag === 0x8769) exifOffset = readU32(view, entry.valueOffset, endian);
    if (entry.tag === 0x8825) gpsOffset = readU32(view, entry.valueOffset, endian);
  }

  if (exifOffset) {
    const exifIfd = readIfd(view, tiffStart + exifOffset, endian);
    for (const entry of exifIfd) {
      if (entry.tag !== 0x9003) continue;
      const text = readAscii(view, valueBase(view, entry, endian, tiffStart), entry.count);
      const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text);
      if (match) {
        const [, y, m, d, hh, mm, ss] = match;
        meta.time = new Date(
          Number(y),
          Number(m) - 1,
          Number(d),
          Number(hh),
          Number(mm),
          Number(ss),
        );
      }
    }
  }

  if (gpsOffset) {
    const gpsIfd = readIfd(view, tiffStart + gpsOffset, endian);
    let latRef = 'N';
    let lngRef = 'E';
    let lat: number[] = [];
    let lng: number[] = [];
    for (const entry of gpsIfd) {
      const base = valueBase(view, entry, endian, tiffStart);
      if (entry.tag === 1) latRef = readAscii(view, base, entry.count) || 'N';
      if (entry.tag === 2) lat = readRationals(view, base, 3, endian);
      if (entry.tag === 3) lngRef = readAscii(view, base, entry.count) || 'E';
      if (entry.tag === 4) lng = readRationals(view, base, 3, endian);
    }
    const latValue = dmsToDegree(lat, latRef);
    const lngValue = dmsToDegree(lng, lngRef);
    if (Number.isFinite(latValue) && Number.isFinite(lngValue)) {
      meta.lat = Number(latValue.toFixed(6));
      meta.lng = Number(lngValue.toFixed(6));
    }
  }

  return meta;
}

export async function readPhotoMeta(file: File): Promise<PhotoMeta> {
  if (!/jpe?g$/i.test(file.name) && file.type !== 'image/jpeg') return {};
  try {
    const buffer = await file.arrayBuffer();
    return parseExif(buffer);
  } catch {
    return {};
  }
}
