import { useEffectEvent, useEffect, useState, useRef } from "react";
import {
  Plus,
  Copy,
  Trash2,
  ArrowUp,
  ArrowDown,
  ImagePlus,
  Type,
  Undo2,
  Redo2,
  ChevronLeft,
  ChevronRight,
  Download,
  Save,
  PanelLeftOpen,
  PanelLeftClose,
  Ellipsis,
  LoaderCircle,
  PilcrowRight,
  PilcrowLeft,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { themeRelativeLuminance } from "@t3tools/shared/themeColors";
import { useOwnerPixelRatio } from "~/lib/pixelRatio";
import { randomUUID } from "~/lib/utils";
import {
  ReaderButton,
  ReaderRowContext,
  IfRowHidden,
} from "~/scient/writing/DocumentReaderControls";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { OFFICE_PREVIEW_MAX_BYTES } from "~/components/files/officePreviewProtocol";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { OfficeModeButton } from "../OfficeModeButton";
import { OfficeThumbnails } from "../OfficeThumbnails";
import type { OfficeFile } from "../officeQuote";
import { officeReaderPlace, officeReaderPlaceKey } from "../officeReaderPlace";
import { officeRevision } from "../officeRevision";
import { type OfficeConsent, OfficeEditing } from "../officeAnalytics";
import { saveOfficeFile } from "../saveOfficeFile";
import {
  openParts,
  read,
  shape,
  shapeText,
  slideReason,
  SlideRefused,
  editText,
  A,
  child,
  type Parts,
} from "./package";
import { useShelfHidden } from "~/scient/documentShelf/ScientDocumentShelf";
import type { OfficeAction, OfficeReason } from "@scientfactory/analytics/office";
import * as Schema from "effect/Schema";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import { readBoundedDocument } from "~/components/files/readBoundedDocument";
import { usePowerPointRevision } from "./revision";
import { draftWriter, reconcileDrafts, withoutPending, type Draft } from "./recovery";
import {
  addObject,
  moveObject,
  editSlides,
  type SlideAction,
  type Rect,
  type Picture,
} from "./slides";
import { Handles, position } from "./Handles";
import { preview } from "./preview";
import { anchorSlide } from "./anchorSlide";
import { useEditorFonts } from "./editorFonts";
import { paragraphAlignment, type TextLayout } from "./textLayout";

function hasExif(bytes: Uint8Array) {
  // APP1 length includes the two length bytes. Stop before compressed scan data.
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 2; i + 10 <= bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xff) {
      i++;
      continue;
    }
    const length = data.getUint16(i + 2);
    if (length < 2) break;
    if (
      marker === 0xe1 &&
      length >= 8 &&
      data.getUint32(i + 4) === 0x45786966 &&
      data.getUint16(i + 8) === 0
    )
      return true;
    i += length + 2;
  }
  return false;
}

async function readPicture(input: File): Promise<Picture> {
  if (input.size > OFFICE_PREVIEW_MAX_BYTES) throw new SlideRefused("too-large", "Image size");
  let bytes = new Uint8Array(await input.arrayBuffer());
  const ext =
    bytes[0] === 137 && bytes[1] === 80
      ? "png"
      : bytes[0] === 255 && bytes[1] === 216
        ? "jpeg"
        : null;
  if (!ext) throw new SlideRefused("image-format", "Unknown image");
  const bitmap = await createImageBitmap(input);
  try {
    // PowerPoint ignores EXIF orientation. Embed the browser's upright pixels
    // for tagged photos only. Never re-encode pictures already in the deck.
    if (ext === "jpeg" && hasExif(bytes)) {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No image canvas");
      context.drawImage(bitmap, 0, 0);
      const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.96 });
      if (jpeg.type !== "image/jpeg" || jpeg.size > OFFICE_PREVIEW_MAX_BYTES)
        throw new SlideRefused("too-large", "Image size");
      bytes = new Uint8Array(await jpeg.arrayBuffer());
    }
    return { ext, bytes, aspect: bitmap.width / bitmap.height };
  } finally {
    bitmap.close();
  }
}

function editingBackground(color: string) {
  const rgb = Number.parseInt(color.slice(1), 16);
  return themeRelativeLuminance({ r: rgb >> 16, g: (rgb >> 8) & 255, b: rgb & 255 }) < 0.179
    ? "white"
    : "black";
}

const isOfficeSaveError = Schema.is(OfficeSaveError);
async function readRevision(url: string, signal: AbortSignal) {
  const bytes = await readBoundedDocument(url, signal, OFFICE_PREVIEW_MAX_BYTES, {
    cache: "no-store",
  });
  return officeRevision(new Uint8Array(bytes));
}

const SLIDE_ACTIONS = {
  add: "slide-add",
  duplicate: "slide-duplicate",
  delete: "slide-delete",
  earlier: "slide-move",
  later: "slide-move",
} as const satisfies Record<SlideAction, OfficeAction>;

type Props = {
  file: Extract<OfficeFile, { path: string }>;
  source: ArrayBuffer;
  writable: boolean;
  renderDeck?: typeof preview;
  saveProject?: typeof saveOfficeFile;
  analyticsConsent?: OfficeConsent;
  onClose: (bytes?: ArrayBuffer) => void;
  /** Editing was turned off: go to the reader, and leave what is not saved as a draft. */
  retire?: boolean;
};
type View = Awaited<ReturnType<typeof preview>>;
type Point = { parts: Parts; index: number };
type Start = {
  key: string;
  revision: string;
  original: Parts;
  recovery: Draft[];
  unavailable: boolean;
  incomplete: boolean;
};
export default function PowerPointEditor(props: Props) {
  const key = officeReaderPlaceKey(props.file);
  const [start, setStart] = useState<Start>();
  const [failed, setFailed] = useState(false);
  const { source } = props;
  const [chosen, setChosen] = useState<Draft>();
  const { citeThread, cwd, path } = props.file;
  const [analytics] = useState(
    () =>
      new OfficeEditing("powerpoint", citeThread.environmentId, cwd, path, props.analyticsConsent),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- usage reports measure from the request for the editor until it is gone.
  useEffect(() => {
    analytics.open();
    return () => analytics.close();
  }, [analytics]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the opened file and durable drafts for this project identity.
  useEffect(() => {
    let live = true;
    void Promise.all([openParts(source), officeRevision(new Uint8Array(source))])
      .then(async ([original, revision]) => {
        let incomplete = false;
        const recovery = await reconcileDrafts(key, revision, () => {
          incomplete = true;
        }).catch(() => null);
        if (live)
          setStart({
            original,
            revision,
            key,
            incomplete,
            recovery: recovery ?? [],
            unavailable: !recovery,
          });
      })
      .catch((cause: unknown) => {
        if (!live) return;
        analytics.failed(slideReason(cause, "unreadable"));
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [source, key, analytics]);
  // Nothing was typed yet before a draft is open; the stored ones stay.
  const isEditing = !failed && !!start && (start.recovery.length < 2 || !!chosen);
  const leave = useEffectEvent(() => props.onClose());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Settings can turn editing off before the editor is open.
  useEffect(() => {
    if (props.retire && !isEditing) leave();
  }, [props.retire, isEditing]);
  if (failed)
    return (
      <div role="alert" className="m-auto max-w-sm space-y-3 p-5 text-sm">
        <p>
          <T>Editing is unavailable. Check that the deck is unsigned, unprotected and readable.</T>
        </p>
        <Button
          onClick={() => {
            analytics.toReader();
            props.onClose();
          }}
        >
          <T>Back to slides</T>
        </Button>
      </div>
    );
  if (!start) return <FileSurfaceLoading />;
  if (start.recovery.length > 1 && !chosen)
    return (
      <div className="m-auto flex max-h-full flex-col gap-2 overflow-auto p-4 text-sm">
        <T>Choose a draft to recover. Other drafts will stay available.</T>
        {start.incomplete && <IncompleteDraft />}
        {start.recovery.map((d) => (
          <Button variant="outline" key={d.id} onClick={() => setChosen(d)}>
            {d.conflicted ? (
              <T>Save conflict</T>
            ) : d.revision === start.revision ? (
              <T>Current file</T>
            ) : (
              <T>Older version</T>
            )}{" "}
            · {d.updated ? new Date(d.updated).toLocaleString() : d.id.slice(0, 8)} · <T>Slide</T>{" "}
            {d.index + 1}
          </Button>
        ))}
        <Button variant="ghost" onClick={() => props.onClose()}>
          <T>Back to slides</T>
        </Button>
      </div>
    );
  return (
    <Editor
      {...props}
      start={start}
      recovered={chosen ?? start.recovery[0]}
      analytics={analytics}
    />
  );
}
function IncompleteDraft() {
  return (
    <p>
      <T>
        Some local drafts could not be fully restored. Their remaining data is still on this device.
      </T>
    </p>
  );
}
function Editor({
  file,
  source,
  start,
  recovered,
  writable,
  onClose,
  retire = false,
  renderDeck = preview,
  saveProject = saveOfficeFile,
  analytics,
}: Props & { start: Start; recovered: Draft | undefined; analytics: OfficeEditing }) {
  const gt = useGT();
  const boundary = usePowerPointRevision();
  const splitHistory = useRef(false);
  const [revision, setRevision] = useState(recovered?.revision ?? start.revision);
  const [base, setBase] = useState<Parts>(start.original);
  const [latest, setLatest] = useState(source);
  const [now, setNow] = useState<Point>({
    parts: recovered?.parts ?? base,
    index: recovered?.index ?? officeReaderPlace(start.key)?.page ?? 0,
  });
  const [past, setPast] = useState<Point[]>([]),
    [future, setFuture] = useState<Point[]>([]);
  const [view, setView] = useState<View>();
  const pixelRatio = useOwnerPixelRatio();
  const [layout, setLayout] = useState<{
    slide: View["opened"]["slides"][number];
    boxes: ReadonlyMap<number, TextLayout>;
  }>();
  const editorFont = useEditorFonts(layout?.boxes);
  const [selected, setSelected] = useState<number>();
  const [typing, setTyping] = useState<number>();
  const [sidebar, setSidebar] = useState(false);
  const [warning, setWarning] = useState("");
  const [saving, setSaving] = useState(false);
  const [storageFailed, setStorageFailed] = useState(start.unavailable);
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [writeDraft] = useState(() => draftWriter(start.key, recovered));
  const [removeFailed, setRemoveFailed] = useState(false);
  const owner = useRef<Draft | undefined>(recovered);
  const [group, setGroup] = useState<Point>();
  const imageInput = useRef<HTMLInputElement>(null);
  const [loadingPicture, setLoadingPicture] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [failedSlide, setFailedSlide] = useState<View["opened"]["slides"][number]>();
  const [paintAttempt, retryPaint] = useState(0);
  const [painted, setPainted] = useState<View["opened"]["slides"][number]>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const activeView = useRef<View | undefined>(undefined);
  const page = Math.min(now.index, (view?.opened.slides.length ?? 1) - 1);
  const slide = view?.opened.slides[page];
  const part = slide?.part;
  const [retained, setRetained] = useState(!!(recovered?.pending || recovered?.conflicted));
  const dirty = now.parts !== base || retained;
  const [attention, setAttention] = useState(false);
  const [conflict, setConflict] = useState(
    !!recovered && (recovered.conflicted === true || recovered.revision !== start.revision),
  );
  function markConflict() {
    if (!conflict)
      analytics.problem({ step: "merge", result: "failed", reason: "changed", shown: true });
    setConflict(true);
    const current = owner.current;
    if (current && !current.conflicted) return persist({ ...current, conflicted: true });
  }
  // A file may have changed while the tab was closed. Once that draft is
  // selected, retain the conflict even if the user closes without typing.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the selected recovery record with IndexedDB.
  useEffect(() => {
    if (
      !recovered ||
      recovered.conflicted ||
      recovered.revision === start.revision ||
      owner.current !== recovered
    )
      return;
    owner.current = { ...recovered, conflicted: true };
    void writeDraft(owner.current).catch(() => setStorageFailed(true));
  }, [recovered, start.revision, writeDraft]);
  const observe = useEffectEvent(async (disk: string, signal: AbortSignal) => {
    if (conflict || owner.current?.conflicted || disk === revision) return;
    const d = owner.current;
    if (d?.pending && (await officeRevision(new Uint8Array(d.pending))) === disk) {
      if (signal.aborted) return;
      if ((d.pendingId ?? d.id) === d.id) {
        accept(d, d.pending, disk);
        // It was in the file after all.
        analytics.worked("save");
      } else {
        const readBack = await openParts(d.pending);
        if (signal.aborted) return;
        analytics.worked("save");
        setBase(readBack);
        setLatest(d.pending);
        setRevision(disk);
        setWarning("");
        if (owner.current) void persist(withoutPending(owner.current, disk));
      }
      return;
    }
    if (!signal.aborted) await markConflict();
  });
  const changed = boundary?.changed;
  const url = boundary?.url;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Compare newly observed bytes with this editor's base after pending writes settle.
  useEffect(() => {
    if (!changed || !url || saving) return;
    const controller = new AbortController();
    void readRevision(url, controller.signal)
      .then((disk) => {
        if (!controller.signal.aborted) return observe(disk, controller.signal);
      })
      .catch(() => {
        /* The mandatory revision check still runs on every save. */
      });
    return () => controller.abort();
  }, [changed, url, saving]);
  const rendered = typing === undefined ? now.parts : (group?.parts ?? now.parts);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Replace the isolated worker only once a committed edit has reopened.
  useEffect(() => {
    const controller = new AbortController();
    let published = false;
    // Retry needs a fresh session after a worker timeout or crash.
    void renderDeck(rendered, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        published = true;
        activeView.current?.close();
        activeView.current = next;
        if (paintAttempt > 0) setFailedSlide(undefined);
        setView(next);
        setFailed(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        analytics.failed("engine");
        analytics.problem({
          step: "draw",
          result: "failed",
          reason: slideReason(cause, "engine"),
          shown: true,
        });
        setFailed(true);
      });
    return () => {
      if (!published) controller.abort();
    };
  }, [rendered, renderDeck, paintAttempt, analytics]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the last published worker on unmount.
  useEffect(() => () => activeView.current?.close(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Paint the selected slide through BetterOffice and cancel obsolete paints.
  useEffect(() => {
    const target = canvas.current;
    if (!view || !target || !slide) return;
    const controller = new AbortController();
    void view.opened
      .editLayout(page, controller.signal)
      .then((boxes) => {
        if (!controller.signal.aborted) setLayout({ slide, boxes });
      })
      .catch(() => {
        // If layout metadata is unavailable, retain the authored alignment.
        if (!controller.signal.aborted) setLayout({ slide, boxes: new Map() });
      });
    void view.opened
      .paint(page, target, 1, pixelRatio, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          setPainted(slide);
          setFailedSlide(undefined);
          analytics.worked("draw");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          analytics.failed("engine");
          analytics.problem({ step: "draw", result: "failed", reason: "engine", shown: true });
          setPainted(undefined);
          setFailedSlide(slide);
        }
      });
    return () => controller.abort();
  }, [view, slide, page, pixelRatio, analytics]);
  const isReady = slide !== undefined && painted === slide;
  const [isOpened, setIsOpened] = useState(false);
  if (isReady && !isOpened) setIsOpened(true);
  const { incomplete, unavailable } = start;
  const hidden = useShelfHidden();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- usage reports count only the time a document is on screen.
  useEffect(() => analytics.show(!hidden), [analytics, hidden]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the first drawn slide is when the deck can be edited, which usage reports measure.
  useEffect(() => {
    if (!isOpened || !root.current) return;
    analytics.ready(source);
    if (recovered) analytics.worked("draft");
    if (incomplete)
      analytics.problem({
        step: "draft",
        result: "failed",
        reason: "draft-unreadable",
        shown: true,
      });
    if (unavailable)
      analytics.problem({ step: "draft", result: "failed", reason: "unavailable", shown: true });
    return analytics.watch(root.current);
  }, [isOpened, analytics, source, recovered, incomplete, unavailable]);

  async function persist(next: Draft | undefined) {
    owner.current = next;
    setRemoveFailed(false);
    setRetained(!!(next?.pending || next?.conflicted));
    try {
      await writeDraft(next);
      setStorageFailed(false);
    } catch {
      // Storage failure must not suppress a project write or its receipt.
      if (!storageFailed)
        analytics.problem({ step: "draft", result: "failed", reason: "not-written", shown: true });
      setStorageFailed(true);
    }
  }
  function checkpoint(point: Point) {
    const d = owner.current;
    const conflicted = conflict || d?.conflicted === true;
    const previous = d?.pending ? { pending: d.pending, pendingId: d.pendingId ?? d.id } : {};
    void persist(
      point.parts === base && !d?.pending && !conflicted
        ? undefined
        : {
            parts: point.parts,
            index: point.index,
            ...previous,
            conflicted,
            id: randomUUID(),
            revision,
          },
    );
  }
  function apply(point: Point) {
    setNow(point);
    checkpoint(point);
    setWarning("");
    setConfirm(false);
  }
  // Move focus before the active control disappears or becomes disabled.
  // A keyboard save while typing must keep the caret and selection.
  function retainFocus(keepCaret = false) {
    const active = document.activeElement;
    if (keepCaret && active instanceof HTMLTextAreaElement) return;
    if (root.current?.contains(active)) root.current.focus({ preventScroll: true });
  }
  function finish() {
    retainFocus();
    setGroup(undefined);
    setTyping(undefined);
  }
  function change(parts: Parts, index = page, typingChange = false) {
    if (!typingChange) retainFocus();
    if (!typingChange || !group || splitHistory.current) setPast([...past.slice(-49), now]);
    splitHistory.current = false;
    if (typingChange && !group) setGroup(now);
    setFuture([]);
    apply({ parts, index });
  }
  function travel(back: boolean) {
    const list = back ? past : future;
    const next = list.at(-1);
    if (!next || saving || loadingPicture) return;
    finish();
    setSelected(undefined);
    analytics.did(back ? "undo" : "redo");
    setPast(back ? list.slice(0, -1) : [...past, now]);
    setFuture(back ? [...future, now] : list.slice(0, -1));
    apply(next);
  }
  function go(index: number) {
    if (navigationBlocked || index === page) return;
    setPainted(undefined);
    setFailedSlide(undefined);
    finish();
    setSelected(undefined);
    setNow({ ...now, index });
  }
  const navigationBlocked = failed || view?.parts !== rendered || saving || loadingPicture;
  const blocked = navigationBlocked || painted !== slide || !slide;
  const width = (slide?.width ?? 0) * 9525,
    height = (slide?.height ?? 0) * 9525;
  function refused(action: OfficeAction, cause: unknown) {
    const reason = slideReason(cause, "unsupported");
    analytics.problem({ step: "edit", result: "refused", reason, action, shown: true });
  }
  function structural(action: SlideAction) {
    if (!part || blocked) return;
    try {
      const result = editSlides(now.parts, page, part, action);
      finish();
      setSelected(undefined);
      change(result.parts, result.index);
      analytics.did(SLIDE_ACTIONS[action]);
    } catch (cause) {
      refused(SLIDE_ACTIONS[action], cause);
      setWarning(gt`This slide has links, sections or objects that cannot safely be changed here.`);
    }
  }
  function insert(picture?: Picture) {
    if (!part || blocked) return;
    const w = picture ? Math.min(width * 0.48, height * 0.55 * picture.aspect) : width * 0.5;
    const h = picture ? w / picture.aspect : height * 0.15;
    try {
      const result = addObject(
        now.parts,
        part,
        { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h },
        picture,
      );
      finish();
      change(result.parts);
      setSelected(result.id);
      if (!picture) setTyping(result.id);
      analytics.did(picture ? "image-insert" : "text-box");
    } catch (cause) {
      refused(picture ? "image-insert" : "text-box", cause);
      setWarning(gt`This object could not be added.`);
    }
  }
  async function addPicture(input: File) {
    setLoadingPicture(true);
    try {
      insert(await readPicture(input));
    } catch (cause) {
      refused("image-insert", cause);
      setWarning(gt`Choose a PNG or JPEG that fits in the 50 MB presentation limit.`);
    }
    setLoadingPicture(false);
  }
  function move(rect: Rect) {
    if (!part || !selected || blocked) return;
    try {
      finish();
      change(moveObject(now.parts, part, selected, rect));
      analytics.did("object-move");
    } catch (cause) {
      refused("object-move", cause);
      setWarning(gt`This object cannot be moved or resized safely.`);
    }
  }
  /** With why the first one that is not offered for editing is not, in a closed word. */
  const { objects, withheld } = (() => {
    const none: never[] = [];
    if (!part || !slide) return { objects: none, withheld: undefined };
    try {
      const doc = read(now.parts, part);
      const all = (slide.objects ?? []).map((box) => {
        try {
          const el = shape(doc, box.id);
          const picture = el.localName === "pic";
          const text = picture ? "" : shapeText(el);
          const first = el.getElementsByTagNameNS(A, "p")[0];
          const paragraph = first && child(first, A, "pPr");
          const dir = paragraph?.getAttribute("rtl");
          const metrics = layout?.slide === slide ? layout.boxes.get(box.id) : undefined;
          const props = el.getElementsByTagNameNS(A, "rPr")[0];
          const color =
            props && child(props, A, "solidFill")?.firstElementChild?.getAttribute("val");
          return {
            object: {
              ...box,
              picture,
              dir,
              metrics,
              align: metrics?.align ?? paragraphAlignment(paragraph?.getAttribute("algn")),
              text,
              font: Number(props?.getAttribute("sz")) || 2200,
              bold: props?.getAttribute("b") === "1",
              color: color && /^[0-9a-f]{6}$/i.test(color) ? "#" + color : "#142338",
            },
            withheld: undefined,
          };
        } catch (cause) {
          return { object: undefined, withheld: slideReason(cause, "unsupported") };
        }
      });
      return {
        objects: all.flatMap(({ object }) => object ?? []),
        withheld: all.find((one) => one.withheld)?.withheld,
      };
    } catch (cause) {
      return { objects: none, withheld: slideReason(cause, "unsupported") };
    }
  })();
  const current = objects.find((o) => o.id === selected);
  const heldBack = isReady ? withheld : undefined;
  // Objects that cannot be edited are not offered, and nothing says so.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells usage reports once for each slide shown, which no event of the person does.
  useEffect(() => {
    if (heldBack && part)
      analytics.problem({ step: "edit", result: "withheld", reason: heldBack, shown: false });
  }, [heldBack, part, analytics]);
  function replace(id: number, text: string, rtl?: boolean) {
    if (!part || loadingPicture) return;
    const action = rtl === undefined ? "type" : "text-direction";
    try {
      change(editText(now.parts, part, id, text, rtl), page, rtl === undefined);
      if (rtl !== undefined) finish();
      analytics.did(action);
    } catch (cause) {
      refused(action, cause);
      setWarning(gt`This change would alter unsupported formatting. Edit one paragraph at a time.`);
    }
  }
  // A verified snapshot can be published while the user continues typing. The
  // acknowledgement belongs to that snapshot alone, even across lost replies.
  function accept(saved: Draft, bytes: ArrayBuffer, digest: string) {
    setRevision(digest);
    setLatest(bytes);
    setBase(saved.parts);
    setWarning("");
    const current = owner.current;
    if (current)
      void persist(current.id === saved.id ? undefined : withoutPending(current, digest));
  }
  async function save(copy = false) {
    const draft = owner.current;
    if (!draft || saving || !dirty || loadingPicture || failed) return;
    if (!copy) analytics.did("save");
    const startedAt = performance.now();
    const saved = () => analytics.worked("save", performance.now() - startedAt);
    const notSaved = (reason: OfficeReason) =>
      analytics.problem({ step: copy ? "copy" : "save", result: "failed", reason, shown: true });
    retainFocus(true);
    splitHistory.current = true;
    setSaving(true);
    setWarning("");
    const controller = new AbortController();
    let upload: ArrayBuffer | undefined;
    let digest: string | undefined;
    let inFlight: { digest: string; bytes: ArrayBuffer; parts: Parts } | undefined;
    const publish = async () => {
      const checked = await renderDeck(now.parts, controller.signal, true);
      const retry = draft.pending && (draft.pendingId ?? draft.id) === draft.id;
      const bytes = (retry && draft.pending) || checked.bytes;
      if (copy) {
        const a = document.createElement("a");
        a.download = (file.path.split(/[\\/]/).at(-1) ?? "Slides.pptx").replace(
          /\.pptx$/i,
          " (edited).pptx",
        );
        a.href = URL.createObjectURL(
          new Blob([bytes], {
            type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          }),
        );
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        analytics.worked("copy");
        analytics.gaveUp("copy");
        return;
      }
      if (attention || conflict || draft.conflicted || !writable) return;
      let expectedRevision = revision;
      if (draft.pending && !retry) {
        // Never replay older content on behalf of a new edit. Rebase only if
        // we can prove the current bytes were that specific earlier attempt.
        if (!boundary?.url) throw new Error("Cannot confirm previous save");
        const disk = await readRevision(boundary.url, controller.signal);
        const earlier = await officeRevision(new Uint8Array(draft.pending));
        if (disk !== revision && disk !== earlier) {
          notSaved("changed");
          await markConflict();
          return;
        }
        const earlierParts = await openParts(draft.pending);
        if (disk === earlier) {
          analytics.worked("save");
          setBase(earlierParts);
          setLatest(draft.pending);
          setRevision(disk);
        } else inFlight = { digest: earlier, bytes: draft.pending, parts: earlierParts };
        expectedRevision = disk;
      }
      upload = bytes;
      digest = await officeRevision(new Uint8Array(bytes));
      const current = owner.current;
      if (!current) return;
      await persist({
        ...current,
        revision: expectedRevision,
        pending: bytes,
        pendingId: draft.id,
      });
      const result = await saveProject({
        environmentId: file.citeThread.environmentId,
        cwd: file.cwd,
        relativePath: file.path,
        expectedRevision,
        bytes: new Uint8Array(bytes),
        mutationId: draft.id,
      });
      if (result.mutationId !== draft.id || result.revision !== digest)
        throw new Error("Save not confirmed");
      accept(draft, bytes, digest);
      saved();
    };
    const handleFailure = async (cause: unknown) => {
      if (isOfficeSaveError(cause)) {
        if (cause.failure === "revision_conflict") {
          if (upload && digest && cause.currentRevision === digest) {
            accept(draft, upload, digest);
            saved();
          } else if (inFlight && cause.currentRevision === inFlight.digest) {
            // The original upload landed after our read but before this guarded
            // write. The rejected request must not reuse its ID with a new base.
            setBase(inFlight.parts);
            setLatest(inFlight.bytes);
            setRevision(inFlight.digest);
            analytics.worked("save");
            const current = owner.current;
            if (current)
              await persist({ ...withoutPending(current, inFlight.digest), id: randomUUID() });
            notSaved("unconfirmed");
            setWarning(gt`The previous save finished. Save again to include your latest edits.`);
          } else {
            notSaved("changed");
            await markConflict();
          }
          return;
        }
        if (cause.failure === "recovery_required") {
          notSaved("needs-review");
          setAttention(true);
          return;
        }
        if (cause.failure === "read_only_in_files") {
          notSaved("read-only");
          setWarning(gt`This file is read-only. Download your edits from More.`);
          return;
        }
      }
      notSaved(upload ? "unconfirmed" : slideReason(cause, "check-failed"));
      setWarning(gt`Save unconfirmed. Your edits are here. Retry or download a copy from More.`);
    };
    await publish()
      .catch(handleFailure)
      .finally(() => {
        controller.abort();
        setSaving(false);
      });
  }
  async function close(discard = false) {
    if (dirty && !discard) {
      finish();
      setConfirm(true);
      return;
    }
    const closing = owner.current;
    try {
      // Drain queued writes first. If no transaction ever succeeded there is
      // nothing on disk to delete, even when IndexedDB is unavailable.
      await writeDraft();
    } catch {
      if (owner.current === closing) setRemoveFailed(true);
      return;
    }
    if (owner.current !== closing) return;
    analytics.toReader();
    onClose(latest === source ? undefined : latest);
  }
  const retired = useEffectEvent(() => onClose(latest === source ? undefined : latest));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Settings can turn editing off behind an open editor, which leaves only once IndexedDB has its draft.
  useEffect(() => {
    if (!retire || saving || loadingPicture) return;
    let live = true;
    const store = async () => {
      let stored: Draft | undefined;
      // Typing goes on meanwhile: only the draft as it is now may be left behind.
      do {
        stored = owner.current;
        await writeDraft(stored);
      } while (live && owner.current !== stored);
      if (live) retired();
    };
    // The notice asks to save or download. Read then leaves as usual.
    void store().catch(() => {
      if (live) setStorageFailed(true);
    });
    return () => {
      live = false;
    };
  }, [retire, saving, loadingPicture, writeDraft]);
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const actions = [
    {
      group: "history",
      label: gt`Undo`,
      icon: <Undo2 />,
      action: "undo",
      disabled: !past.length || saving || loadingPicture,
    },
    {
      group: "history",
      label: gt`Redo`,
      icon: <Redo2 />,
      action: "redo",
      disabled: !future.length || saving || loadingPicture,
    },
    {
      group: "insert",
      label: gt`New slide`,
      icon: <Plus />,
      action: "add",
      disabled: blocked,
    },
    {
      group: "insert",
      label: gt`Text box`,
      icon: <Type />,
      action: "text",
      disabled: blocked,
    },
    {
      group: "insert",
      label: gt`Picture`,
      icon: <ImagePlus />,
      action: "picture",
      disabled: blocked,
    },
  ] as const;
  function run(action: (typeof actions)[number]["action"]) {
    switch (action) {
      case "undo":
        return travel(true);
      case "redo":
        return travel(false);
      case "add":
        return structural("add");
      case "text":
        return insert();
      case "picture":
        return imageInput.current?.click();
    }
  }
  if (!view && !failed) return <FileSurfaceLoading />;
  return (
    <div
      data-office-editor=""
      ref={root}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDownCapture={(e) => {
        if (e.nativeEvent.isComposing || (!e.metaKey && !e.ctrlKey)) return;
        const k = e.key.toLowerCase();
        if (!["z", "y", "s"].includes(k)) return;
        e.stopPropagation();
        e.preventDefault();
        if (k === "s") {
          if (!attention && !conflict && writable) void save();
        } else travel(k === "z" && !e.shiftKey);
      }}
    >
      <div className="scient-document-controls">
        <div
          ref={setRow}
          className="scient-pdf-toolbar"
          onMouseDown={(event) => {
            if (typing !== undefined) event.preventDefault();
          }}
        >
          <ReaderButton
            label={sidebar ? gt`Hide slides` : gt`Show slides`}
            onClick={() => setSidebar(!sidebar)}
          >
            {sidebar ? <PanelLeftClose /> : <PanelLeftOpen />}
          </ReaderButton>
          <div className="scient-pdf-toolbar-separator" />
          <ReaderButton
            className="scient-pdf-action-page-step"
            label={gt`Previous slide`}
            disabled={navigationBlocked || page <= 0}
            onClick={() => go(page - 1)}
          >
            <ChevronLeft />
          </ReaderButton>
          <span className="scient-pdf-page-control tabular-nums">
            {page + 1} / {view?.opened.slides.length}
          </span>
          <ReaderButton
            className="scient-pdf-action-page-step"
            label={gt`Next slide`}
            disabled={navigationBlocked || page + 1 >= (view?.opened.slides.length ?? 0)}
            onClick={() => go(page + 1)}
          >
            <ChevronRight />
          </ReaderButton>
          <div className="scient-pdf-toolbar-separator" />
          {actions.map(({ label, icon, action, disabled, group }) => (
            <div
              key={action}
              className={
                group === "history"
                  ? "ppt-history flex @max-[280px]/scient-document-controls:hidden"
                  : "ppt-insert flex items-center @max-[370px]/scient-document-controls:hidden"
              }
            >
              {action === "add" ? <div className="scient-pdf-toolbar-separator" /> : null}
              <ReaderButton label={label} onClick={() => run(action)} disabled={disabled}>
                {icon}
              </ReaderButton>
            </div>
          ))}
          <div className="flex-1" />
          <ReaderButton
            className="relative"
            label={saving ? gt`Saving…` : gt`Save`}
            disabled={
              !dirty || saving || loadingPicture || attention || conflict || !writable || failed
            }
            onClick={() => void save()}
          >
            {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
            {dirty && !saving ? (
              <span
                aria-label={gt`Unsaved edits`}
                className="absolute end-1 top-1 size-1.5 rounded-full bg-primary ring-2 ring-background"
              />
            ) : null}
          </ReaderButton>
          <OfficeModeButton
            to="read"
            disabled={saving || loadingPicture}
            onPress={() => void close()}
          />
          <DropdownMenu>
            <DropdownMenuTrigger render={<ReaderButton label={gt`More editing actions`} />}>
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <ReaderRowContext value={row}>
                {actions.map(({ label, icon, action, disabled, group }) => (
                  <IfRowHidden key={action} selector={".ppt-" + group}>
                    <DropdownMenuItem disabled={disabled} onClick={() => run(action)}>
                      {icon}
                      {label}
                    </DropdownMenuItem>
                  </IfRowHidden>
                ))}
              </ReaderRowContext>
              {current && !current.picture ? (
                <>
                  <DropdownMenuItem
                    disabled={blocked}
                    onClick={() => replace(current.id, current.text, false)}
                  >
                    <PilcrowLeft />
                    <T>Left to right</T>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={blocked}
                    onClick={() => replace(current.id, current.text, true)}
                  >
                    <PilcrowRight />
                    <T>Right to left</T>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuItem disabled={blocked} onClick={() => structural("duplicate")}>
                <Copy />
                <T>Duplicate slide</T>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={blocked || page === 0}
                onClick={() => structural("earlier")}
              >
                <ArrowUp />
                <T>Move slide earlier</T>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={blocked || page + 1 === view?.opened.slides.length}
                onClick={() => structural("later")}
              >
                <ArrowDown />
                <T>Move slide later</T>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={blocked || view?.opened.slides.length === 1}
                onClick={() => structural("delete")}
              >
                <Trash2 />
                <T>Delete slide</T>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!dirty || saving || loadingPicture || failed}
                onClick={() => void save(true)}
              >
                <Download />
                <T>Download edited copy</T>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <input
          ref={imageInput}
          type="file"
          className="hidden"
          accept="image/png,image/jpeg"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void addPicture(f);
          }}
        />
      </div>
      {removeFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 p-2 text-xs">
          <p className="w-full">
            <T>Could not delete the local draft. It may reappear when you reopen this file.</T>
          </p>
          <Button
            variant="outline"
            size="compact"
            disabled={saving}
            onClick={() => void close(true)}
          >
            <T>Retry</T>
          </Button>
          <Button
            variant="destructive-outline"
            size="compact"
            disabled={saving}
            onClick={() => {
              analytics.toReader();
              onClose(latest === source ? undefined : latest);
            }}
          >
            <T>Close anyway</T>
          </Button>
          <Button
            variant="ghost"
            size="compact"
            onClick={() => {
              setRemoveFailed(false);
              setConfirm(false);
            }}
          >
            <T>Cancel</T>
          </Button>
        </div>
      ) : confirm ? (
        <div className="flex items-center justify-between gap-2 p-2 text-xs">
          <T>Discard unsaved edits?</T>
          <Button
            variant="destructive-outline"
            size="compact"
            onClick={() => void close(true)}
            disabled={saving || loadingPicture}
          >
            <T>Discard</T>
          </Button>
          <Button variant="ghost" size="compact" onClick={() => setConfirm(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
      {!removeFailed &&
      (warning ||
        attention ||
        failed ||
        storageFailed ||
        start.incomplete ||
        conflict ||
        (recovered && dirty)) ? (
        <div role="status" className="border-b border-border bg-muted px-3 py-2 text-xs">
          {attention
            ? gt`Check File versions before continuing. You can download your edits from More.`
            : warning ||
              (failed
                ? gt`Cannot draw this version. Undo the last change.`
                : conflict
                  ? dirty
                    ? gt`The project file changed. Saving is blocked. Choose Read to discard your edits.`
                    : gt`The project file changed. Choose Read to see the new version.`
                  : recovered && dirty
                    ? gt`Recovered unsaved edits.`
                    : null)}
          {conflict && dirty && !confirm && (
            <div className="mt-1">
              <Button
                variant="outline"
                size="compact"
                onClick={() => void save(true)}
                disabled={saving || loadingPicture || failed}
              >
                <Download />
                <T>Download edited copy</T>
              </Button>
            </div>
          )}
          {start.incomplete && <IncompleteDraft />}
          {storageFailed && (
            <p>
              <T>
                Local recovery unavailable. Save to the project or download a copy before closing.
              </T>
            </p>
          )}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {sidebar && view ? (
          <OfficeThumbnails
            pages={view.opened.slides}
            paint={view.opened.reader.thumbnail}
            label={gt`Slide`}
            active={page}
            onSelect={go}
            onError={() => {
              analytics.problem({ step: "draw", result: "failed", reason: "engine", shown: true });
              setWarning(gt`A slide thumbnail could not be drawn.`);
            }}
          />
        ) : null}
        <div
          className="min-w-0 flex-1 scrollbar-gutter-both overflow-auto bg-muted/60 p-4 [overflow-anchor:none]"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              finish();
              setSelected(undefined);
            }
          }}
        >
          {slide ? (
            <div
              ref={anchorSlide}
              className="relative mx-auto w-full bg-white shadow-sm"
              dir="ltr"
              style={{
                containerType: "inline-size",
                aspectRatio: slide.width / slide.height,
                maxWidth: slide.width,
              }}
            >
              {failedSlide === slide && !failed ? (
                <div
                  role="alert"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted text-xs text-foreground"
                >
                  <T>This slide could not be drawn.</T>
                  <Button
                    variant="outline"
                    size="compact"
                    onClick={() => {
                      retryPaint((n) => n + 1);
                    }}
                  >
                    <T>Retry slide</T>
                  </Button>
                </div>
              ) : null}
              <canvas
                key={page}
                ref={canvas}
                hidden={failed || painted !== slide}
                className="absolute inset-0 size-full"
                onClick={() => {
                  finish();
                  setSelected(undefined);
                }}
              />
              {!failed &&
                painted === slide &&
                objects.map((o) => {
                  const style = position(o, width, height);
                  const cqw = (pixels: number) => (100 * pixels) / slide.width + "cqw";
                  return typing === o.id ? (
                    <textarea
                      key={o.id}
                      aria-label={o.name}
                      autoFocus
                      dir={
                        o.dir === "1" || o.dir === "true"
                          ? "rtl"
                          : o.dir === "0" || o.dir === "false"
                            ? "ltr"
                            : "auto"
                      }
                      disabled={loadingPicture}
                      value={o.text}
                      onBlur={finish}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          finish();
                        }
                      }}
                      onChange={(e) => replace(o.id, e.target.value)}
                      className="absolute z-10 resize-none overflow-auto leading-[1.2] outline-1 outline-blue-600"
                      style={{
                        ...style,
                        fontFamily: o.metrics
                          ? `"${editorFont(o.metrics.fontId)}", Arial`
                          : "Arial",
                        textAlign: o.align,
                        // Physical slide insets stay fixed when the text direction changes.
                        padding: [
                          cqw(o.metrics?.top ?? 4.8),
                          cqw(o.metrics?.right ?? 9.6),
                          "0",
                          cqw(o.metrics?.left ?? 9.6),
                        ].join(" "),
                        fontSize: cqw(o.metrics?.size ?? o.font / 75),
                        fontWeight: (o.metrics?.bold ?? o.bold) ? 700 : 400,
                        fontStyle: o.metrics?.italic ? "italic" : "normal",
                        color: o.color,
                        backgroundColor: editingBackground(o.color),
                      }}
                    />
                  ) : (
                    <button
                      key={o.id}
                      type="button"
                      aria-label={
                        o.picture ? gt`Select ${{ name: o.name }}` : gt`Edit ${{ name: o.name }}`
                      }
                      aria-description={o.text}
                      disabled={blocked}
                      className="absolute cursor-pointer hover:outline hover:outline-blue-500 focus-visible:outline focus-visible:outline-blue-600 aria-pressed:outline aria-pressed:outline-blue-500"
                      style={style}
                      aria-pressed={selected === o.id}
                      onClick={() => {
                        setSelected(o.id);
                        if (!o.picture) setTyping(o.id);
                      }}
                    />
                  );
                })}
              {current && !blocked && painted === slide ? (
                <Handles
                  box={current}
                  width={width}
                  height={height}
                  picture={current.picture}
                  onMove={move}
                />
              ) : null}
            </div>
          ) : null}
          {!objects.length && !blocked ? (
            <p className="mt-3 text-center text-xs text-muted-foreground">
              <T>No editable objects on this slide.</T>
            </p>
          ) : null}
          {slide?.notes ? (
            <p dir="auto" className="mt-4 select-text text-sm whitespace-pre-wrap">
              {slide.notes}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
