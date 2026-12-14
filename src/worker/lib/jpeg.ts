/**
 * JPEG のマーカーを読み、寸法の取得とメタデータの除去を行う。
 * 端末側の再エンコードで EXIF は消えるはずだが、送られてきたデータを信用せず、
 * サーバー側でも位置情報を含みうるセグメントを取り除く。
 * 画像データ本体（SOS 以降）はデコードしないので、CPU 時間はわずか。
 */

// 取り除くセグメント: APP1（EXIF・XMP）, APP3〜APP15（IPTC など）, COM（コメント）
// 残すセグメント: APP0（JFIF）, APP2（ICC プロファイル。色の再現に必要）
const shouldStrip = (marker: number) =>
  marker === 0xe1 || (marker >= 0xe3 && marker <= 0xef) || marker === 0xfe;

const isSOF = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

export type JpegInfo = { width: number; height: number; bytes: Uint8Array };

export class InvalidJpegError extends Error {}

export function sanitizeJpeg(input: Uint8Array): JpegInfo {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    throw new InvalidJpegError("not a jpeg");
  }
  const kept: Uint8Array[] = [input.subarray(0, 2)]; // SOI
  let width = 0;
  let height = 0;
  let i = 2;

  while (i < input.length) {
    if (input[i] !== 0xff) throw new InvalidJpegError("broken marker");
    const marker = input[i + 1];
    if (marker === 0xff) { i++; continue; } // 埋め草
    if (marker === 0xda) {
      // SOS: ここから先は画像データ。そのまま残す
      kept.push(input.subarray(i));
      break;
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      throw new InvalidJpegError("unexpected marker");
    }
    if (i + 4 > input.length) throw new InvalidJpegError("truncated");
    const len = (input[i + 2] << 8) | input[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > input.length) throw new InvalidJpegError("truncated segment");

    if (isSOF(marker)) {
      height = (input[i + 5] << 8) | input[i + 6];
      width = (input[i + 7] << 8) | input[i + 8];
    }
    if (!shouldStrip(marker)) kept.push(input.subarray(i, end));
    i = end;
  }

  if (!width || !height) throw new InvalidJpegError("no frame header");
  const total = kept.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of kept) { out.set(p, o); o += p.length; }
  return { width, height, bytes: out };
}
