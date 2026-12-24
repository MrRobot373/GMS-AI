/**
 * Pictures in a chat answer (docs/15-gem-ai.md#pictures). The model writes its answer straight away and puts a mark
 * where pictures belong, [[pictures: gallery | Tesla Model 3 dashboard]]. The app sees each mark as it's written and
 * finds its pictures while the rest of the answer is still coming, so words never wait for pictures; the page shows a
 * placeholder until they're in. A mark nothing good was found for leaves the answer.
 */
import type { PictureGroup, ShownImage } from "@aatmiq/db";
import { splitPictures, withoutPictures, type PictureMark } from "@aatmiq/shared";
import { findGallery, findPicture, type PictureDeps } from "./web-images";

/** Places with pictures in one answer; more are left out. */
export const MAX_PICTURE_MARKS = 4;
/** Searches at once: the vision model that checks them is often the one writing the answer. */
const AT_ONCE = 2;
/** After the last word, how long pictures still being looked for are waited for. */
export const pictureWait = { ms: 45_000 };

/** What the model is told, where pictures are on. */
export const picturesPrompt = (): string =>
  [
    "",
    "",
    "You can show real pictures from the web in your answer. Write a mark on a line of its own where the pictures belong, and the app finds and checks them:",
    "- [[pictures: one | induction motor cutaway photo]]: one large picture of the thing explained.",
    "- [[pictures: side | Tesla navigation map touchscreen]]: a smaller picture beside the paragraph that follows, for one feature or part. Good under the headings of an answer that goes through several parts.",
    "- [[pictures: gallery | Tesla Model 3 dashboard interior]]: up to four pictures of one subject, for an overview near the start or when someone wants to see examples.",
    "- [[pictures: compare | traditional Indian kitchen interior | modern minimalist kitchen interior]]: two or three things side by side.",
    "When: things people picture (products, vehicles, places, buildings, designs, anatomy, animals, food, how a machine or process works), and whenever someone asks to see something. Decide yourself; don't wait to be asked and don't ask. Not for writing, code, maths, translation, small talk, a quick fact or the person's own files and data.",
    `How: at most ${MAX_PICTURE_MARKS} marks, each beside the words it illustrates, never all at the end. The search words are 3 to 8 English words that make sense on their own: name the subject in full (\"Tesla Model Y climate controls touchscreen\", not \"its controls\"), with the model, version, place or period that matters. Only the general subject: never names or details from the person's own work.`,
    "The answer must read well without them, since a picture may not be found: don't write \"as shown above\" or describe a picture, and never write image links.",
  ].join("\n");

type Found = ShownImage & { imageUrl: string };

export class AnswerPictures {
  private jobs = new Map<string, Promise<void>>();
  private done = new Map<string, PictureGroup | null>();
  private queue: (() => void)[] = [];
  private active = 0;
  private closed = false;

  constructor(
    private deps: PictureDeps,
    private o: {
      question: string;
      /** Addresses of pictures already shown in this chat. */
      shown: Set<string>;
      signal: AbortSignal;
      /** Tells the page a mark's pictures (null: none). */
      onGroup: (mark: string, group: PictureGroup | null) => void;
      onError: (e: unknown) => void;
    },
  ) {}

  /** Start on any mark the answer has now that it didn't have before. */
  scan(text: string) {
    // Cheap for the many pieces of an answer without one.
    if (this.closed || !/\[\[picture/i.test(text)) return;
    let before = "";
    for (const part of splitPictures(text)) {
      if (typeof part === "string") before += part;
      else if (!this.jobs.has(part.mark) && this.jobs.size < MAX_PICTURE_MARKS && part.queries.length) this.jobs.set(part.mark, this.start(part, before));
    }
  }

  private async start(m: PictureMark, before: string) {
    if (this.active >= AT_ONCE) await new Promise<void>((r) => this.queue.push(r));
    else this.active++;
    let group: PictureGroup | null = null;
    try {
      if (!this.closed && !this.o.signal.aborted) {
        const items = await this.find(m, `${this.o.question.slice(0, 500)}\n\n${before.trim().slice(-900)}`);
        if (items.length) group = { mark: m.mark, layout: m.layout, items };
      }
    } catch (e) {
      this.o.onError(e);
    } finally {
      // The place goes straight to the next in line.
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
    if (this.closed) return;
    this.done.set(m.mark, group);
    this.o.onGroup(m.mark, group);
  }

  private async find(m: PictureMark, context: string): Promise<ShownImage[]> {
    const want = (query: string) => ({ query, shows: query, context, exclude: this.o.shown });
    // Two searches running side by side can choose the same picture: the first keeps it.
    const keep = (found: (Found | null)[]) =>
      found.flatMap((p) => {
        if (!p || this.o.shown.has(p.imageUrl)) return [];
        const { imageUrl, ...image } = p;
        this.o.shown.add(imageUrl);
        return [image];
      });
    if (m.layout === "gallery") return keep(await findGallery(this.deps, want(m.queries[0]!)));
    const items: ShownImage[] = [];
    for (const q of m.queries) items.push(...keep([await findPicture(this.deps, want(q))]));
    return items;
  }

  /** The finished answer: waits a little for pictures on their way, then keeps the marks that have some. */
  async finish(text: string): Promise<{ text: string; groups: PictureGroup[] | null }> {
    this.scan(text);
    const pending = splitPictures(text).flatMap((p) => (typeof p !== "string" && this.jobs.has(p.mark) ? [this.jobs.get(p.mark)!] : []));
    if (pending.length && !this.o.signal.aborted) {
      let timer: NodeJS.Timeout | undefined;
      let stop = () => {};
      const enough = new Promise<void>((r) => {
        timer = setTimeout(r, pictureWait.ms);
        stop = r;
        this.o.signal.addEventListener("abort", stop, { once: true });
      });
      await Promise.race([Promise.all(pending), enough]);
      clearTimeout(timer);
      this.o.signal.removeEventListener("abort", stop);
    }
    this.closed = true;
    const groups: PictureGroup[] = [];
    // A mark written twice shows its pictures once.
    const kept = withoutPictures(text, (m) => {
      const g = this.done.get(m.mark);
      if (!g || groups.includes(g)) return "";
      groups.push(g);
      return m.mark;
    });
    return { text: kept, groups: groups.length ? groups : null };
  }
}
