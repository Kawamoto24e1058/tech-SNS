// ストーリーズ用の画像を端末側で作る。
// - ストーリーは 1080×1920（9:16）、通常投稿は 1080×1350（4:5）。写真は切り抜かず全体を中央に置き、余白はぼかした写真で埋める
// - canvas で描き直して JPEG にするため、EXIF（位置情報など）は残らない
// - 向き（Orientation）は createImageBitmap が EXIF に従って正しく回転させる

export const STORY_W = 1080;
export const STORY_H = 1920;
export const FEED_W = 1080;
export const FEED_H = 1350; // 通常投稿は 4:5（Instagram で縦にいちばん大きく表示される比率）

export type Format = "story" | "feed";
export const SIZE: Record<Format, { w: number; h: number }> = {
  story: { w: STORY_W, h: STORY_H },
  feed: { w: FEED_W, h: FEED_H },
};
const QUALITY = 0.88;

export type ComposedImage = { blob: Blob; thumb: Blob; width: number; height: number };

const THUMB_W = 270;

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", quality),
  );

export const composeStory = (file: Blob) => composeImage(file, "story");

/** 投稿の形式（ストーリー 9:16 / 通常投稿 4:5）の画像を作る */
export async function composeImage(file: Blob, format: Format): Promise<ComposedImage> {
  const { w: STORY_W, h: STORY_H } = SIZE[format];
  const src = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = STORY_W;
    canvas.height = STORY_H;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";

    const srcRatio = src.width / src.height;
    const storyRatio = STORY_W / STORY_H;

    if (Math.abs(srcRatio - storyRatio) < 0.02) {
      // ほぼ 9:16 ならそのまま全面に描く
      ctx.drawImage(src, 0, 0, STORY_W, STORY_H);
    } else {
      // 背景: 写真を画面いっぱいに拡大し、小さく縮めてから引き伸ばしてぼかす
      // （ctx.filter の blur は古い Safari で使えないため、この方法にしている）
      const small = document.createElement("canvas");
      small.width = 27;
      small.height = 48;
      const sctx = small.getContext("2d")!;
      const cover = Math.max(small.width / src.width, small.height / src.height);
      sctx.drawImage(
        src,
        (small.width - src.width * cover) / 2,
        (small.height - src.height * cover) / 2,
        src.width * cover,
        src.height * cover,
      );
      ctx.drawImage(small, 0, 0, STORY_W, STORY_H);
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.fillRect(0, 0, STORY_W, STORY_H);

      // 前景: 写真全体が収まる大きさで中央に置く
      const contain = Math.min(STORY_W / src.width, STORY_H / src.height);
      const w = Math.round(src.width * contain);
      const h = Math.round(src.height * contain);
      ctx.drawImage(src, Math.round((STORY_W - w) / 2), Math.round((STORY_H - h) / 2), w, h);
    }

    return await encode(canvas);
  } finally {
    src.close();
  }
}

/** 仕上がった canvas から、送信用の JPEG と一覧用の縮小版を作る */
export async function encode(canvas: HTMLCanvasElement): Promise<ComposedImage> {
  const t = document.createElement("canvas");
  t.width = THUMB_W;
  t.height = Math.round((THUMB_W * canvas.height) / canvas.width);
  const tctx = t.getContext("2d")!;
  tctx.imageSmoothingQuality = "high";
  tctx.drawImage(canvas, 0, 0, t.width, t.height);
  const [blob, thumb] = await Promise.all([toJpeg(canvas, QUALITY), toJpeg(t, 0.75)]);
  return { blob, thumb, width: canvas.width, height: canvas.height };
}
