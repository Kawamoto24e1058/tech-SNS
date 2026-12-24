// 写真に文字を描き込む。プレビューと送信用の画像で同じ描き方をするため、どちらも canvas で描く。
// 位置と大きさは画像の幅・高さに対する割合で持つので、表示サイズが変わっても同じ見た目になる。
// 書体は端末に入っている標準の書体だけを使う（外部の書体ファイルは使わない）。

export type TextStyle = "plain" | "box";
export type TextItem = {
  id: string;
  text: string;
  x: number; // 中心の位置（0〜1）
  y: number;
  size: number; // 文字の大きさ（画像の幅に対する割合）
  color: string;
  style: TextStyle;
};

export const TEXT_COLORS = ["#ffffff", "#000000", "#ec4899", "#8b5cf6", "#facc15", "#22c55e", "#3b82f6"];
export const TEXT_SIZES = [
  { label: "小", value: 0.055 },
  { label: "中", value: 0.08 },
  { label: "大", value: 0.115 },
];
export const MAX_TEXT_LENGTH = 120;

const FONT = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
const LINE_HEIGHT = 1.25;

/** 背景つきの文字は、文字色が明るければ黒地、暗ければ白地にする */
const isLight = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
};

export type HitBox = { id: string; x: number; y: number; w: number; h: number };

/** 文字を描き、当たり判定用の枠（canvas の座標）を返す */
export function drawTexts(ctx: CanvasRenderingContext2D, width: number, height: number, items: TextItem[]): HitBox[] {
  const boxes: HitBox[] = [];
  for (const it of items) {
    const lines = it.text.split("\n");
    const fontPx = it.size * width;
    ctx.save();
    ctx.font = `800 ${fontPx}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const lineH = fontPx * LINE_HEIGHT;
    const cx = it.x * width;
    const cy = it.y * height;
    const top = cy - (lineH * lines.length) / 2;
    const padX = fontPx * 0.35;
    const padY = fontPx * 0.12;
    let maxW = 0;
    lines.forEach((line, i) => {
      const w = ctx.measureText(line).width;
      maxW = Math.max(maxW, w);
      const ly = top + lineH * (i + 0.5);
      if (it.style === "box" && line.trim()) {
        ctx.fillStyle = isLight(it.color) ? "rgba(0,0,0,0.75)" : "rgba(255,255,255,0.92)";
        roundRect(ctx, cx - w / 2 - padX, ly - lineH / 2 - padY / 2 + padY, w + padX * 2, lineH - padY, fontPx * 0.22);
        ctx.fill();
      }
      ctx.fillStyle = it.color;
      if (it.style === "plain") {
        // 写真の上でも読めるよう、うっすら影を付ける
        ctx.shadowColor = isLight(it.color) ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.45)";
        ctx.shadowBlur = fontPx * 0.18;
      }
      ctx.fillText(line, cx, ly);
      ctx.shadowBlur = 0;
    });
    ctx.restore();
    boxes.push({ id: it.id, x: cx - maxW / 2 - padX, y: top, w: maxW + padX * 2, h: lineH * lines.length });
  }
  return boxes;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 仕上がった画像に文字を描き込んだ canvas を返す */
export async function renderWithTexts(base: Blob, items: TextItem[]): Promise<HTMLCanvasElement> {
  const img = await createImageBitmap(base);
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  img.close();
  drawTexts(ctx, canvas.width, canvas.height, items);
  return canvas;
}
