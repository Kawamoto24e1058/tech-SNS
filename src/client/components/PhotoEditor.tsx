import { useEffect, useRef, useState, type PointerEvent } from "react";
import { encode, SIZE, type ComposedImage, type Format } from "../lib/image";
import {
  drawTexts,
  MAX_TEXT_LENGTH,
  renderWithTexts,
  TEXT_COLORS,
  TEXT_SIZES,
  type HitBox,
  type TextItem,
  type TextStyle,
} from "../lib/textOverlay";

export type EditorResult = { image: ComposedImage; hasText: boolean; caption: string };

const MAX_CAPTION = 2200;
const countTags = (s: string) => s.match(/#[^\s#]+/g)?.length ?? 0;

/**
 * 撮った写真の確認と仕上げ。文字を入れる（指で動かせる）・通常投稿ならキャプションを書く。
 * 送るボタンを押したときに、文字を画像に描き込む。
 */
export function PhotoEditor({
  base,
  format,
  postLabel,
  postSub,
  keepSub,
  canSave,
  textNeedsReview,
  onBack,
  onSend,
}: {
  textNeedsReview: boolean;
  base: ComposedImage;
  format: Format;
  postLabel: string;
  postSub: string;
  keepSub: string;
  canSave: boolean;
  onBack: () => void;
  onSend: (r: EditorResult, post: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const bitmap = useRef<ImageBitmap | null>(null);
  const boxes = useRef<HitBox[]>([]);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean; startX: number; startY: number } | null>(null);
  const [texts, setTexts] = useState<TextItem[]>([]);
  const [editing, setEditing] = useState<TextItem | null>(null);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const { w: W, h: H } = SIZE[format];

  // 元画像を読み込む
  useEffect(() => {
    let alive = true;
    createImageBitmap(base.blob).then((b) => {
      if (!alive) return b.close();
      bitmap.current = b;
      setSize((s) => ({ ...s })); // 描き直し
    });
    return () => {
      alive = false;
      bitmap.current?.close();
      bitmap.current = null;
    };
  }, [base]);

  // 表示する大きさ（縦横比を保って、入る最大の大きさ）
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const scale = Math.min(r.width / W, r.height / H);
      setSize({ w: Math.floor(W * scale), h: Math.floor(H * scale) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [W, H]);

  // 描画（プレビューも canvas で描くので、送る画像と同じ見た目になる）
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !size.w || !bitmap.current) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bitmap.current, 0, 0, c.width, c.height);
    const shown = editing ? texts.filter((t) => t.id !== editing.id) : texts;
    boxes.current = drawTexts(ctx, c.width, c.height, shown).map((b) => ({ ...b, x: b.x / dpr, y: b.y / dpr, w: b.w / dpr, h: b.h / dpr }));
  }, [size, texts, editing]);

  const point = (e: PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function onDown(e: PointerEvent) {
    const p = point(e);
    const hit = [...boxes.current].reverse().find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
    if (!hit) return;
    const t = texts.find((x) => x.id === hit.id)!;
    drag.current = { id: hit.id, dx: p.x - t.x * size.w, dy: p.y - t.y * size.h, moved: false, startX: p.x, startY: p.y };
    (e.target as Element).setPointerCapture(e.pointerId);
  }
  function onMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const p = point(e);
    if (Math.hypot(p.x - d.startX, p.y - d.startY) > 6) d.moved = true;
    if (!d.moved) return;
    const clamp = (v: number) => Math.min(0.97, Math.max(0.03, v));
    setTexts((ts) => ts.map((t) => (t.id === d.id ? { ...t, x: clamp((p.x - d.dx) / size.w), y: clamp((p.y - d.dy) / size.h) } : t)));
  }
  function onUp() {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) setEditing(texts.find((t) => t.id === d.id) ?? null); // タップで編集
  }

  const addText = () =>
    setEditing({ id: crypto.randomUUID(), text: "", x: 0.5, y: 0.42, size: TEXT_SIZES[1].value, color: TEXT_COLORS[0], style: "plain" });

  function finishEdit(t: TextItem | null) {
    if (!t) return setEditing(null);
    const text = t.text.trim();
    setTexts((ts) => {
      const others = ts.filter((x) => x.id !== t.id);
      return text ? [...others, { ...t, text }] : others; // 空なら消す
    });
    setEditing(null);
  }

  async function finalImage(): Promise<ComposedImage> {
    if (texts.length === 0) return base;
    return encode(await renderWithTexts(base.blob, texts));
  }

  async function send(post: boolean) {
    setBusy(true);
    try {
      onSend({ image: await finalImage(), hasText: texts.length > 0, caption: caption.trim() }, post);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    const img = await finalImage();
    const file = new File([img.blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    try {
      if (nav.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        setSaved(true);
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    setSaved(true);
  }

  const tagCount = countTags(caption);
  const captionError = tagCount > 30 ? "ハッシュタグは 30 個までです" : "";
  const reviewNote = texts.length > 0 && format === "story" && textNeedsReview ? "文字入りの写真は、承認されてから投稿されます" : "";

  return (
    <main className="cam editor">
      <div className="cam-top">
        <button type="button" className="link cam-link" onClick={onBack}>‹ 撮り直す</button>
        <span className="cam-name">{format === "feed" ? "投稿" : "ストーリー"}</span>
        <button type="button" className="cam-pill" onClick={addText} aria-label="文字を入れる">Aa 文字</button>
      </div>
      <div className="cam-frame" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className="editor-canvas"
          style={{ width: size.w, height: size.h }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          aria-label="写真のプレビュー。文字は指で動かせます"
        />
        {texts.length > 0 && !editing && <div className="cam-toast">文字は指で動かせます・タップで編集</div>}
      </div>
      <div className="cam-sheet">
        {format === "feed" && (
          <label className="caption-field">
            <span className="sr-only">キャプション</span>
            <textarea
              rows={2}
              maxLength={MAX_CAPTION}
              placeholder="キャプションを書く…（#ハッシュタグ も OK）"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
            />
            <span className="caption-count">{caption.length}/{MAX_CAPTION}・# {tagCount}/30</span>
          </label>
        )}
        {captionError && <p className="error">{captionError}</p>}
        <button type="button" className="two-line" disabled={busy || !!captionError} onClick={() => send(true)}>
          {postLabel}
          <span className="btn-sub">{reviewNote || postSub}</span>
        </button>
        <button type="button" className="secondary two-line cam-secondary" disabled={busy || !!captionError} onClick={() => send(false)}>
          ストックに保存
          <span className="btn-sub">{keepSub}</span>
        </button>
        {canSave && (
          <button type="button" className="link cam-link" style={{ alignSelf: "center" }} onClick={save}>
            {saved ? "保存しました" : "端末にも保存"}
          </button>
        )}
      </div>
      {editing && <TextEditor item={editing} onDone={finishEdit} />}
    </main>
  );
}

/** 文字の入力（画面全体に重ねて表示） */
function TextEditor({ item, onDone }: { item: TextItem; onDone: (t: TextItem | null) => void }) {
  const [t, setT] = useState(item);
  const set = <K extends keyof TextItem>(k: K, v: TextItem[K]) => setT((x) => ({ ...x, [k]: v }));
  const boxStyle = t.style === "box";
  return (
    <div className="text-editor" role="dialog" aria-label="文字の入力">
      <div className="cam-top">
        <button type="button" className="link cam-link" onClick={() => onDone({ ...t, text: "" })}>削除</button>
        <div className="row" style={{ gap: 8 }}>
          {TEXT_SIZES.map((s) => (
            <button key={s.label} type="button" className={`chip${t.size === s.value ? " is-on" : ""}`} onClick={() => set("size", s.value)}>
              {s.label}
            </button>
          ))}
          <button type="button" className={`chip${boxStyle ? " is-on" : ""}`} onClick={() => set("style", (boxStyle ? "plain" : "box") as TextStyle)} aria-label="背景をつける">
            背景
          </button>
        </div>
        <button type="button" className="cam-pill" onClick={() => onDone(t)}>完了</button>
      </div>
      <textarea
        autoFocus
        className="text-input"
        maxLength={MAX_TEXT_LENGTH}
        rows={3}
        value={t.text}
        placeholder="文字を入力"
        onChange={(e) => set("text", e.target.value)}
        style={{
          color: boxStyle ? undefined : t.color,
          fontSize: Math.round(t.size * 360),
          background: boxStyle ? (parseInt(t.color.slice(1, 3), 16) > 200 ? "#000c" : "#fffe") : "transparent",
          ...(boxStyle && { color: t.color }),
        }}
      />
      <div className="color-row" role="radiogroup" aria-label="文字の色">
        {TEXT_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={t.color === c}
            aria-label={`色 ${c}`}
            className={`swatch${t.color === c ? " is-on" : ""}`}
            style={{ background: c }}
            onClick={() => set("color", c)}
          />
        ))}
      </div>
    </div>
  );
}
