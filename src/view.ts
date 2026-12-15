import { FileView, Menu, Notice, Platform, Scope, setIcon, TFile, WorkspaceLeaf } from "obsidian";
import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask, TextContent, TextItem } from "pdfjs-dist/types/src/display/api";
import type { TextLayer } from "pdfjs-dist/types/src/display/text_layer";
import { annotationMarkdownLink } from "./links";
import { AnnotationIndex, AnnotationQuoteRange, MARK_COLORS, MarkStyle, newAnnotation, newPageNote, normalizePageLabel, NormalizedRect, PdfAnnotation } from "./model";
import { buildQuoteTextRuns, extendAnnotationQuote, normalizeQuoteRanges, normalizeQuoteText, quoteAnchorFields, quoteFromPageRanges, quoteRangesForSlices, quoteRangeVersionForItems, QuoteRangeVersion, QuoteRunSlice, QuoteTextRun } from "./annotation-text";
import { annotationTarget, comparableFileName, QuoteAnnotationRecord, quoteAnnotations } from "./legacy";
import { loadPdf } from "./pdf-runtime";
import { fitLetterSpacing, textFitSegments, textNodeSlices } from "./text-fit";
import { displayPageNumber } from "./page-labels";
import { DesktopPdfZoom } from "./desktop-zoom";
import { MobilePdfZoom } from "./mobile-zoom";
import { mobileColourPickerPosition, PaletteRect, SELECTION_PALETTE_MARGIN, SelectionPageBounds, selectionPalettePosition, visibleSelectionPages } from "./selection-palette";
import { AnnotationColour, AnnotationColourPreference, resolveAnnotationColour } from "./annotation-colour";
import { mobileSelectionColours } from "./mobile-selection-colours";
import {
  cacheOutlineHeadingLocation,
  centeredOutlineScrollTop,
  currentOutlineEntry,
  filterOutlineEntries,
  findExactOutlineHeading,
  outlineDestinationOffset,
  ResolvedOutlineEntry,
  resolvePdfOutline,
} from "./outline";
import { DocumentBundle, LegacyAnnotationRecord, loadLegacyAnnotations, openBundle } from "./storage";
import type { AnnotationSearchSource } from "./annotation-search-index";
import type { MobileToolbarPreferences } from "./toolbar-state";

export const LUMEN_VIEW_TYPE = "lumen-pdf-view";
export type PdfTheme = "light" | "sepia" | "dark";
const CARD_HEIGHT = 132;
const CARD_OVERSCAN = 5;
const MAX_INSPECTOR_SCROLL_HEIGHT = 1_000_000;
const MAX_CANVAS_PIXELS = 12_000_000;
const MAX_MARK_CANVAS_PIXELS = 4_000_000;
const MAX_SEARCH_CACHE_CHARS = 24_000_000;
const MAX_SEARCH_CACHE_SPANS = 150_000;
const MAX_SEARCH_RECTS_PER_PAGE = 300;
const MAX_DOM_MARK_RECTS = 96;
const MARK_RECTS_PER_FRAME = 1_200;
const MARK_RECTS_PER_SCROLL_FRAME = 240;
const MARK_HIT_GRID_SIZE = 32;
const PAGE_BUILD_BATCH = 64;
const MAX_CONCURRENT_PAGE_MOUNTS = 1;
const PAGE_UNMOUNT_DELAY_MS = 1_800;
const SCROLL_IDLE_DELAY_MS = 100;
/** Font size used to measure substitute-font widths when fitting the selection layer. */
const TEXT_FIT_MEASURE_PX = 100;
const TEXT_LAYER_IDLE_DELAY_MS = 80;
// Only documents whose full-detail renders are measured as expensive wait this
// long after scrolling stops before sharpening; cheap pages sharpen at once.
const PAGE_DETAIL_DELAY_MS = 320;
const PAGE_GAP_PX = 18;
const SCROLL_PREVIEW_DPR = .65;
// Pages within this margin of the viewport are rendered ahead of time, so a
// steady scroll reaches pages that are already painted.
// Mobile uses the same one-viewport margin: phone pages are small, and the
// per-canvas pixel cap still bounds the zoomed-in worst case.
const PAGE_PREFETCH_MARGIN = "100% 0px 100%";
const MOBILE_PAGE_PREFETCH_MARGIN = "100% 0px 100%";
// Rendering is scheduled by measured cost rather than fixed delays. While a
// scroll moves, pages keep rendering as long as pages-arriving-per-second
// times the measured render time stays within these shares of wall time.
// Previews are drawn within the larger share, full detail within the smaller.
// Beyond the larger share (fast flings, or slow documents) rendering waits.
const SCROLL_RENDER_BUDGET = .5;
const SCROLL_DETAIL_BUDGET = .25;
const MOBILE_SCROLL_RENDER_BUDGET = .35;
const MOBILE_SCROLL_DETAIL_BUDGET = .18;
// Full-detail renders at or under this cost sharpen with no post-scroll delay.
const CHEAP_DETAIL_RENDER_MS = 34;
// Conservative estimates until the document's own renders have been timed.
const INITIAL_PREVIEW_RENDER_MS = 45;
const INITIAL_DETAIL_RENDER_MS = 70;
const RENDER_COST_SMOOTHING = .3;
const RENDER_SLICE_YIELD_MS = 8;
const SCROLL_VELOCITY_SMOOTHING_MS = 100;
// Recently read pages keep their finished canvas for a while after they leave
// the prefetch margin, so scrolling back shows them instantly instead of
// re-rendering. Budgets are in canvas pixels (4 bytes each): about 96 MB on
// desktop and 32 MB on mobile, well inside WebKit's total canvas allowance.
const PAGE_CANVAS_CACHE_PIXELS = 24_000_000;
const MOBILE_PAGE_CANVAS_CACHE_PIXELS = 8_000_000;
const CURRENT_PAGE_VIEWPORT_FRACTION = .12;
const CURRENT_PAGE_MIN_OFFSET = 72;
const CURRENT_PAGE_MAX_OFFSET = 160;
// offsetTop rounds to whole CSS pixels, while mobile scrolling can land on a
// fractional device-pixel boundary. Absorb that rounding at the reading line.
const MOBILE_PAGE_BOUNDARY_TOLERANCE = 1;
const SEARCH_WHITESPACE = /\s/;
const MOBILE_MAX_CANVAS_PIXELS = 6_000_000;
const MOBILE_MAX_MARK_CANVAS_PIXELS = 2_000_000;
const MOBILE_MAX_SEARCH_CACHE_CHARS = 8_000_000;
const MOBILE_MAX_SEARCH_CACHE_SPANS = 55_000;
const MOBILE_MAX_DOM_MARK_RECTS = 48;
const MOBILE_PAGE_BUILD_BATCH = 32;
const MOBILE_CARD_OVERSCAN = 3;
const MOBILE_LONG_PRESS_MS = 560;
const MOBILE_MARK_RECTS_PER_FRAME = 600;
const MOBILE_MARK_RECTS_PER_SCROLL_FRAME = 120;
const MOBILE_MAX_SEARCH_RECTS_PER_PAGE = 180;
const MOBILE_MAX_SEARCH_RESULT_CARDS = 80;
const OUTLINE_PRIORITY_VALIDATION_LIMIT = 12;
const OUTLINE_BACKGROUND_ENTRY_LIMIT = 48;
const OUTLINE_REFINEMENT_PAUSE_MS = 12;

interface ObsidianMobilePlatformMetrics {
  mobileDeviceHeight?: number;
  mobileKeyboardHeight?: number;
  mobileSoftKeyboardVisible?: boolean;
}

interface PageState {
  pageNumber: number;
  shell: HTMLElement;
  stage: HTMLElement | null;
  canvasHost: HTMLElement | null;
  searchHost: HTMLElement | null;
  textHost: HTMLElement | null;
  markHost: HTMLElement | null;
  page?: PDFPageProxy;
  renderTask?: RenderTask;
  textTask?: TextLayer;
  mounted: boolean;
  rendering: boolean;
  canvasReady: boolean;
  canvasDetailReady: boolean;
  textReady: boolean;
  textRendering: boolean;
  wanted: boolean;
  visibleRatio: number;
  renderedPixelRatio: number;
  unmountTimer?: number;
  textTimer?: number;
  renderGeneration: number;
  textGeneration: number;
  markGeneration: number;
  markFrame?: number;
  markHitGrid?: Map<number, PdfAnnotation[]>;
  markWideHits?: PdfAnnotation[];
  searchTextRuns?: SearchTextRun[];
  quoteTextRuns?: QuoteDomRun[];
  quoteRangeVersion?: QuoteRangeVersion;
}

interface CachedPageCanvas {
  canvas: HTMLCanvasElement;
  zoom: number;
  pixelRatio: number;
  detail: boolean;
  pixels: number;
}

interface PendingSelection {
  quote: string;
  pages: Map<number, NormalizedRect[]>;
  quoteRanges: Map<number, AnnotationQuoteRange[]>;
  quoteRangeVersions: Map<number, QuoteRangeVersion>;
  nativeRange: Range;
  paletteBounds: SelectionPageBounds[];
}

interface ZoomAnchor {
  page: number;
  xRatio: number;
  yRatio: number;
  viewportX: number;
  viewportY: number;
}

interface QuoteDomRun extends QuoteTextRun {
  element: HTMLElement;
}

interface SearchHit {
  page: number;
  start: number;
  end: number;
  before: string;
  match: string;
  after: string;
  rects: NormalizedRect[];
}

interface SearchTextRun {
  start: number;
  end: number;
  element: HTMLElement;
  charStarts: number[];
  charEnds: number[];
}

interface NormalizedSearchText {
  text: string;
  charStarts: number[];
  charEnds: number[];
}

interface SearchPageData {
  text: string;
  spans: QuoteTextSpan[];
}

interface QuoteTextSpan {
  start: number;
  end: number;
  rect: NormalizedRect;
}

interface QuotePageIndex {
  page: number;
  start: number;
  end: number;
  spans: QuoteTextSpan[];
}

interface QuoteDocumentIndex {
  text: string;
  pages: QuotePageIndex[];
}

function isPdfTextItem(item: TextContent["items"][number]): item is TextItem {
  return typeof item === "object" && item !== null && "str" in item;
}

function errorName(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;
}

function iconButton(icon: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = createEl("button");
  button.className = "lumen-icon-button";
  button.setAttribute("aria-label", label);
  setIcon(button, icon);
  button.addEventListener("click", event => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

let outlineHeadingSequence = 0;
let toolbarActionsSequence = 0;

function normalizeSearchText(value: string): NormalizedSearchText {
  let text = "";
  const charStarts: number[] = [];
  const charEnds: number[] = [];
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;
  for (let index = 0; index < value.length; index++) {
    if (SEARCH_WHITESPACE.test(value[index])) {
      if (text && pendingSpaceStart < 0) pendingSpaceStart = index;
      if (pendingSpaceStart >= 0) pendingSpaceEnd = index + 1;
      continue;
    }
    if (pendingSpaceStart >= 0) {
      text += " ";
      charStarts.push(pendingSpaceStart);
      charEnds.push(pendingSpaceEnd);
      pendingSpaceStart = -1;
      pendingSpaceEnd = -1;
    }
    text += value[index];
    charStarts.push(index);
    charEnds.push(index + 1);
  }
  return { text, charStarts, charEnds };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finiteNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function rectangleValues(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length < 4) return null;
  const values = value.slice(0, 4).map(item => finiteNumber(item, Number.NaN));
  return values.every(Number.isFinite) ? [values[0], values[1], values[2], values[3]] : null;
}

function firstUnknown(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function parseTags(value: string): string[] {
  return Array.from(new Set(value.split(",").map(tag => tag.trim().replace(/^#/, "")).filter(Boolean)));
}

function markLabel(style: MarkStyle): string {
  if (style === "dashed") return "dashed underline";
  if (style === "dotted") return "dotted underline";
  if (style === "strike") return "strike-through";
  if (style === "comment") return "comment";
  return style;
}

export class LumenPdfView extends FileView {
  private readonly mobileRuntime = Platform.isMobile;
  private pdfDocument: PDFDocumentProxy | null = null;
  private pdfPageLabels: string[] | null = null;
  private pdfWorker: PDFWorker | null = null;
  private workerPort: Worker | null = null;
  private bundle: DocumentBundle | null = null;
  private documentHash: string | null = null;
  private index = new AnnotationIndex();
  private rootEl!: HTMLElement;
  private scrollEl!: HTMLElement;
  private pagesEl!: HTMLElement;
  private toolbarEl!: HTMLElement;
  private toolbarActionsEl: HTMLElement | null = null;
  private toolbarToggleButton: HTMLButtonElement | null = null;
  private mobileToolbarMediaQuery: MediaQueryList | null = null;
  private mobileToolbarCollapsed = false;
  private searchPanel!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchResults!: HTMLElement;
  private outlinePanel!: HTMLElement;
  private outlineInput!: HTMLInputElement;
  private outlineList!: HTMLElement;
  private outlineButton: HTMLButtonElement | null = null;
  private outlineEntries: ResolvedOutlineEntry[] = [];
  private outlineFilterTimer = 0;
  private outlineRenderRaf = 0;
  private outlineFocusRaf = 0;
  private activeOutlineId: string | null = null;
  private readonly outlineItemById = new Map<string, HTMLButtonElement>();
  private readonly outlineValidationTasks = new Map<string, Promise<void>>();
  private themeButton: HTMLButtonElement | null = null;
  private inspector!: HTMLElement;
  private inspectorList!: HTMLElement;
  private inspectorQuery!: HTMLInputElement;
  private annotationCount!: HTMLElement;
  private observer: IntersectionObserver | null = null;
  private readonly pages = new Map<number, PageState>();
  private readonly mountedPages = new Set<PageState>();
  private readonly pendingPageMounts: PageState[] = [];
  private readonly queuedPageMounts = new Set<PageState>();
  private readonly wantedPages = new Set<PageState>();
  private readonly pageCanvasCache = new Map<number, CachedPageCanvas>();
  private pageCanvasCachePixels = 0;
  private activePageMounts = 0;
  private zoom = 1.25;
  private desktopZoom: DesktopPdfZoom | null = null;
  private desktopZoomPreview: number | null = null;
  private mobileZoom: MobilePdfZoom | null = null;
  private mobileZoomAnchor: ZoomAnchor | null = null;
  private mobilePinchSuppressUntil = 0;
  private mobileFitMode = this.mobileRuntime;
  private baselineWidth = 760;
  private baselineHeight = 984;
  private currentPage = 1;
  private theme: PdfTheme;
  private activeFilter: "all" | "highlights" | "notes" = "all";
  private activeColor = "all";
  private inspectorSort: "newest" | "oldest" | "page" = "newest";
  private selection: PendingSelection | null = null;
  private selectionPalette: HTMLElement | null = null;
  private selectionPaletteCleanup: (() => void) | null = null;
  private selectionPaletteColourCleanup: (() => void) | null = null;
  private selectionPaletteRaf = 0;
  private suppressNextSelectionCapture = false;
  private extensionGroupId: string | null = null;
  private editor: HTMLElement | null = null;
  private searchGeneration = 0;
  private inspectorRaf = 0;
  private currentPageRaf = 0;
  private scrollIdleTimer = 0;
  private pagePreviewTimer = 0;
  private pagePreviewReadyAt = 0;
  private pageDetailTimer = 0;
  private pageDetailReadyAt = 0;
  private lastScrollTop = 0;
  private scrollDirection: -1 | 1 = 1;
  private isScrolling = false;
  private fastScrolling = false;
  private previewRenderMs = INITIAL_PREVIEW_RENDER_MS;
  private textFitContext: CanvasRenderingContext2D | null = null;
  private detailRenderMs = INITIAL_DETAIL_RENDER_MS;
  private scrollVelocity = 0;
  private lastScrollEventAt = 0;
  private instantJumpPending = false;
  private pageNotePlacement = false;
  private pageNoteButton: HTMLButtonElement | null = null;
  private readonly pageTextCache = new Map<number, SearchPageData>();
  private pageTextCacheChars = 0;
  private pageTextCacheSpans = 0;
  private readonly searchHitsByPage = new Map<number, SearchHit[]>();
  private activeSearchHit: SearchHit | null = null;
  private inspectorCacheRevision = -1;
  private inspectorCacheKey = "";
  private inspectorCache: PdfAnnotation[] = [];
  private documentGeneration = 0;
  private readerReady = false;
  private pageInput!: HTMLInputElement;
  private pageTotal!: HTMLElement;
  private zoomLabel!: HTMLElement;
  private selectionChangeTimer = 0;
  private mobileResizeTimer = 0;
  private longPressTimer = 0;
  private longPressPointerId: number | null = null;
  private longPressX = 0;
  private longPressY = 0;
  private suppressNextAnnotationClick = false;
  private ignoreContextMenuUntil = 0;
  private mobileSuspended = false;
  private mobileLayoutWidth = 0;
  private mobileDocumentClearance = 0;
  private mobileViewportBaselineWidth = 0;
  private mobileViewportBaselineHeight = 0;
  private mobilePanelHeight = 0;
  private mobileKeyboardProbeTimer = 0;
  private mobileKeyboardProbeCount = 0;
  private mobileSafeArea = { left: 0, right: 0, bottom: 0 };

  constructor(
    leaf: WorkspaceLeaf,
    initialTheme: PdfTheme = "light",
    private readonly onThemeChange?: (theme: PdfTheme) => void,
    private readonly legacyAnnotationFolder = "PDF annotations",
    private readonly automaticPdfBackups = false,
    private readonly onReaderReady?: () => void,
    private readonly onAnnotationsChanged?: (source: AnnotationSearchSource) => void,
    private readonly toolbarPreferences?: MobileToolbarPreferences,
    private readonly vaultAnnotationColour?: AnnotationColourPreference,
    private showPrintedPageNumbers = false,
  ) {
    super(leaf);
    this.theme = initialTheme;
    // A view scope is active only while this PDF pane has focus. Its bindings
    // shadow inherited/global bindings, so Cmd/Ctrl+F cannot invoke another
    // plugin's find command while it opens Lumen's PDF search.
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "f", () => {
      this.toggleSearch();
      return false;
    });
    this.scope.register(["Mod", "Shift"], "a", () => {
      this.toggleInspector();
      return false;
    });
    this.scope.register(["Mod", "Shift"], "=", () => {
      this.zoomIn();
      return false;
    });
    this.scope.register(["Mod"], "-", () => {
      this.zoomOut();
      return false;
    });
    this.scope.register(["Mod"], "0", () => {
      this.resetZoom();
      return false;
    });
    if (this.mobileRuntime) this.scope.register([], "Escape", () => {
      if (this.editor) this.closeEditor();
      else if (this.selectionPalette) this.closeSelectionPalette();
      else if (this.searchPanel?.classList.contains("is-open")) this.toggleSearch();
      else if (this.outlinePanel?.classList.contains("is-open")) this.toggleOutline();
      else if (this.inspector?.classList.contains("is-open")) this.toggleInspector();
      else if (this.pageNotePlacement) this.togglePageNotePlacement();
      else return true;
      return false;
    });
  }

  getViewType(): string { return LUMEN_VIEW_TYPE; }
  getDisplayText(): string { return this.file?.basename ?? "Lumen PDF"; }
  getIcon(): string { return "file-text"; }
  canAcceptExtension(extension: string): boolean { return extension.toLowerCase() === "pdf"; }

  getAnnotationSearchSource(): AnnotationSearchSource | null {
    const bundle = this.bundle;
    if (!bundle || !this.file) return null;
    return {
      hash: bundle.hash,
      folder: bundle.folder,
      pdfPath: this.file.path,
      index: this.index,
      pageLabels: this.pdfPageLabels,
      flush: () => bundle.repository.flushJournal(),
    };
  }

  private reportAnnotationChange(): void {
    const source = this.getAnnotationSearchSource();
    if (source) this.onAnnotationsChanged?.(source);
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("lumen-host");
    if (!this.mobileRuntime) return;
    const doc = this.containerEl.ownerDocument;
    const viewWindow = doc.defaultView;
    this.registerDomEvent(doc, "selectionchange", () => this.scheduleMobileSelectionCapture());
    this.registerDomEvent(doc, "visibilitychange", () => this.handleMobileVisibilityChange());
    this.registerDomEvent(doc, "pointerdown", event => {
      const target = event.target;
      if (!(target instanceof Node) || this.rootEl?.contains(target) || this.selectionPalette?.contains(target) || this.editor?.contains(target)) return;
      this.closeSelectionPalette();
      this.closeEditor();
    }, true);
    const probeAfterTextFocus = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches("input, textarea, [contenteditable=true]")) {
        this.startMobileKeyboardProbe();
      }
    };
    this.registerDomEvent(doc, "focusin", probeAfterTextFocus);
    this.registerDomEvent(doc, "focusout", probeAfterTextFocus);
    if (viewWindow) {
      this.registerDomEvent(viewWindow, "resize", () => this.scheduleMobileViewportUpdate(40));
      const tabletLayout = viewWindow.matchMedia("(min-width: 600px)");
      this.mobileToolbarMediaQuery = tabletLayout;
      const updateToolbar = () => this.updateMobileToolbarState();
      tabletLayout.addEventListener("change", updateToolbar);
      this.register(() => tabletLayout.removeEventListener("change", updateToolbar));
    }
    const viewport = viewWindow?.visualViewport;
    if (viewport) {
      const update = () => this.scheduleMobileViewportUpdate(24);
      viewport.addEventListener("resize", update, { passive: true });
      viewport.addEventListener("scroll", update, { passive: true });
      this.register(() => {
        viewport.removeEventListener("resize", update);
        viewport.removeEventListener("scroll", update);
      });
    }
  }

  onResize(): void {
    if (this.mobileRuntime) this.scheduleMobileViewportUpdate();
    this.scheduleSelectionPalettePosition();
  }

  async onClose(): Promise<void> {
    await this.teardownDocument();
  }

  async onLoadFile(file: TFile): Promise<void> {
    const generation = ++this.documentGeneration;
    await this.teardownDocument(false);
    if (generation !== this.documentGeneration) return;
    const bytes = await this.app.vault.readBinary(file);
    if (generation !== this.documentGeneration) return;
    const bundle = await openBundle(this.app.vault, file, bytes, this.automaticPdfBackups, () => this.reportAnnotationChange());
    if (generation !== this.documentGeneration) return;
    // Mobile WebViews have a small process budget. Restore annotations before
    // starting PDF parsing/canvases, instead of overlapping both memory peaks.
    // Attach a rejection handler immediately on desktop too: worker startup
    // can fail before the annotation read settles.
    const indexPromise = bundle.repository.load().then(index => ({ index }), (error: unknown) => ({ error }));
    const mobileIndex = this.mobileRuntime ? await indexPromise : null;
    if (generation !== this.documentGeneration) return;
    if (mobileIndex && "error" in mobileIndex) throw mobileIndex.error;
    try {
      const loaded = await loadPdf(bytes, this.mobileRuntime);
      let pageLabels: string[] | null = null;
      try { pageLabels = await loaded.document.getPageLabels(); }
      catch (error) { console.warn("Lumen could not read PDF page labels", error); }
      if (generation !== this.documentGeneration) {
        try { await loaded.document?.destroy?.(); } catch { /* a newer document owns the view */ }
        try { await Promise.resolve(loaded.worker?.destroy?.()); } catch { /* already gone */ }
        loaded.port?.terminate();
        return;
      }
      this.pdfDocument = loaded.document;
      this.pdfPageLabels = pageLabels;
      this.pdfWorker = loaded.worker;
      this.workerPort = loaded.port;
      this.documentHash = bundle.hash;
      this.mobileToolbarCollapsed = this.mobileRuntime ? this.toolbarPreferences?.restore(bundle.hash) ?? false : false;
      this.buildShell(file);
      await this.buildPages(generation);
      if (generation !== this.documentGeneration) return;
      this.readerReady = true;
      try { this.onReaderReady?.(); }
      catch (error) { console.warn("Lumen could not initialize PDF view state", error); }
      const restored = mobileIndex ?? await indexPromise;
      if (generation !== this.documentGeneration) return;
      if ("error" in restored) {
        throw restored.error;
      }
      this.bundle = bundle;
      this.index = restored.index;
      this.reportAnnotationChange();
      for (const state of this.mountedPages) this.renderMarks(state.pageNumber);
      this.refreshInspector();
      window.setTimeout(() => {
        if (generation === this.documentGeneration) void this.loadOutline(generation);
      }, 0);
    } catch (error) {
      if (generation === this.documentGeneration) await this.teardownDocument();
      throw error;
    }
  }

  async onUnloadFile(): Promise<void> {
    await this.teardownDocument();
  }

  toggleSearch(): void {
    const opening = !this.searchPanel.classList.contains("is-open");
    if (opening && this.outlinePanel.classList.contains("is-open")) this.toggleOutline();
    if (opening && this.mobileRuntime && this.inspector.classList.contains("is-open")) this.toggleInspector();
    if (opening) {
      this.searchPanel.addClass("is-open");
      window.setTimeout(() => this.searchInput.focus(), 0);
    } else this.closeSearchPanel(false);
  }

  private closeSearchPanel(keepPdfMatches: boolean): void {
    this.searchPanel.removeClass("is-open");
    if (this.mobileRuntime) this.searchInput.blur();
    if (keepPdfMatches) return;
    this.searchGeneration++;
    this.clearSearchFlashes();
    this.searchInput.value = "";
    this.searchResults.empty();
  }

  toggleOutline(): void {
    if (!this.outlineEntries.length) return;
    const opening = !this.outlinePanel.classList.contains("is-open");
    if (opening && this.searchPanel.classList.contains("is-open")) this.toggleSearch();
    if (opening && this.mobileRuntime && this.inspector.classList.contains("is-open")) this.toggleInspector();
    this.outlinePanel.classList.toggle("is-open", opening);
    this.outlineButton?.classList.toggle("is-active", opening);
    this.outlineButton?.setAttribute("aria-pressed", String(opening));
    if (opening) {
      this.renderOutline();
      window.cancelAnimationFrame(this.outlineFocusRaf);
      this.outlineFocusRaf = window.requestAnimationFrame(() => {
        this.focusCurrentOutlineItem();
        // Off-screen rows can initially use content-visibility's intrinsic
        // height. Recenter once their real height has been laid out.
        this.outlineFocusRaf = window.requestAnimationFrame(() => {
          this.outlineFocusRaf = 0;
          this.focusCurrentOutlineItem();
        });
      });
      if (!this.mobileRuntime) window.setTimeout(() => this.outlineInput.focus(), 0);
    } else if (this.mobileRuntime) {
      this.outlineInput.blur();
    }
  }

  toggleInspector(): void {
    const opening = !this.inspector.classList.contains("is-open");
    if (opening && this.mobileRuntime) {
      if (this.searchPanel.classList.contains("is-open")) this.toggleSearch();
      if (this.outlinePanel.classList.contains("is-open")) this.toggleOutline();
    }
    this.inspector.classList.toggle("is-open", opening);
    this.rootEl.classList.toggle("has-inspector", opening);
    if (opening) this.refreshInspector(true);
    else {
      if (this.mobileRuntime) {
        const active = this.containerEl.ownerDocument.activeElement;
        if (active instanceof HTMLElement && this.inspector.contains(active)) active.blur();
      }
      window.cancelAnimationFrame(this.inspectorRaf);
      this.inspectorList.empty();
      this.inspectorList.scrollTop = 0;
      this.inspector.querySelector(".lumen-inspector-detail")?.remove();
    }
  }

  previousPage(): void { this.goToPage(this.currentPage - 1); }
  nextPage(): void { this.goToPage(this.currentPage + 1); }
  zoomIn(): void {
    void this.setZoom(this.mobileRuntime ? this.zoom + .25 : (Math.floor(this.currentZoom() * 4 + .0001) + 1) / 4);
  }
  zoomOut(): void {
    void this.setZoom(this.mobileRuntime ? this.zoom - .25 : (Math.ceil(this.currentZoom() * 4 - .0001) - 1) / 4);
  }
  resetZoom(): void {
    if (this.mobileRuntime) {
      this.mobileFitMode = true;
      void this.setZoom(this.mobileFitZoom(), true);
      return;
    }
    void this.setZoom(1.25);
  }

  /** Restore lightweight view state without exposing the renderer internals. */
  restorePage(page: number): void { this.goToPage(page, "instant"); }
  restoreZoom(zoom: number, mobileFit = false): Promise<void> {
    if (this.mobileRuntime) {
      this.mobileFitMode = mobileFit;
      const target = mobileFit ? this.mobileFitZoom() : zoom;
      if (Math.abs(target - this.zoom) < .001) return Promise.resolve();
      return this.setZoom(target, true);
    }
    return this.setZoom(zoom);
  }
  isMobileView(): boolean { return this.mobileRuntime; }
  getDocumentHash(): string | null { return this.documentHash; }
  canRestoreReadingPosition(): boolean {
    return this.readerReady && !this.isScrolling && this.desktopZoomPreview === null && !this.mobileSuspended
      && !this.editor && !this.selectionPalette;
  }
  isReaderReady(): boolean { return this.readerReady; }
  usesMobileFit(): boolean { return this.mobileRuntime && this.mobileFitMode; }
  minimumZoom(): number { return this.mobileRuntime ? 0.25 : 0.5; }
  currentZoom(root = this.rootEl): number {
    // A state-manager cleanup can run after this view has switched documents.
    // Keep the old root's scale available without parsing its display label.
    if (root && root !== this.rootEl) {
      const previousZoom = Number(root.dataset.zoom);
      if (Number.isFinite(previousZoom) && previousZoom > 0) return previousZoom;
    }
    return this.desktopZoomPreview ?? this.zoom;
  }

  async revealAnnotation(idOrGroupId: string): Promise<boolean> {
    const members = this.index.inGroup(idOrGroupId);
    if (!members.length) return false;
    const target = this.index.get(idOrGroupId) ?? members.slice().sort((a, b) => a.page - b.page || a.createdAt - b.createdAt)[0];
    this.goToPage(target.page);
    const state = this.pages.get(target.page);
    if (state && !state.canvasReady) await this.mountPage(state, true);
    window.setTimeout(() => {
      this.flashAnnotation(this.index.groupId(target));
      const mark = state?.markHost?.querySelector<HTMLElement>(`[data-annotation-id="${target.id}"]`);
      if (mark) this.openEditor(target, mark);
      else if (state) this.openEditorAtRect(target, this.annotationClientRect(target, state));
    }, 360);
    return true;
  }

  togglePageNotePlacement(): void {
    this.pageNotePlacement = !this.pageNotePlacement;
    this.pageNoteButton?.classList.toggle("is-active", this.pageNotePlacement);
    this.pageNoteButton?.setAttribute("aria-pressed", String(this.pageNotePlacement));
    this.rootEl?.classList.toggle("is-placing-page-note", this.pageNotePlacement);
  }

  async checkpointAnnotations(): Promise<void> {
    if (this.bundle) await this.bundle.repository.checkpoint(this.index);
  }

  async flushAnnotationJournal(): Promise<void> {
    if (this.bundle) await this.bundle.repository.flushJournal();
  }

  async exportAnnotations(): Promise<string | null> {
    if (!this.bundle || !this.file) return null;
    return this.bundle.repository.exportReadable(this.index, this.file.name, this.showPrintedPageNumbers, this.pdfPageLabels);
  }

  private buildShell(file: TFile): void {
    this.contentEl.empty();
    this.rootEl = this.contentEl.createDiv({ cls: `lumen-reader theme-${this.theme}` });
    this.rootEl.classList.toggle("is-mobile", this.mobileRuntime);
    const appAccent = this.getAppAccentColor();
    if (appAccent) this.rootEl.style.setProperty("--lumen-accent", appAccent);
    this.rootEl.style.setProperty("--lumen-zoom", String(this.zoom));
    this.rootEl.dataset.zoom = String(this.zoom);
    this.toolbarEl = this.rootEl.createDiv({ cls: "lumen-toolbar" });
    this.scrollEl = this.rootEl.createDiv({ cls: "lumen-scroll" });
    this.pagesEl = this.scrollEl.createDiv({ cls: "lumen-pages" });
    if (!this.mobileRuntime) this.desktopZoom = new DesktopPdfZoom(this.scrollEl, {
      isReady: () => this.readerReady && Boolean(this.pdfDocument) && this.rootEl.isConnected
        && this.scrollEl.clientWidth > 0 && this.scrollEl.clientHeight > 0,
      currentZoom: () => this.zoom,
      begin: () => this.beginDesktopZoom(),
      preview: (zoom, x, y) => this.previewDesktopZoom(zoom, x, y),
      commit: (zoom, x, y) => this.commitDesktopZoom(zoom, x, y),
      cancel: () => this.clearDesktopZoomPreview(),
    });
    else this.mobileZoom = new MobilePdfZoom(this.scrollEl, {
      isReady: () => this.readerReady && Boolean(this.pdfDocument) && !this.mobileSuspended
        && this.rootEl.isConnected && this.scrollEl.clientWidth > 0 && this.scrollEl.clientHeight > 0,
      currentZoom: () => this.zoom,
      begin: (x, y) => {
        this.mobileZoomAnchor = this.captureZoomAnchor(x, y);
        this.mobilePinchSuppressUntil = Number.POSITIVE_INFINITY;
        this.cancelMobileLongPress();
        window.clearTimeout(this.selectionChangeTimer);
        this.containerEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
        this.beginDesktopZoom();
      },
      preview: (zoom, x, y) => this.previewDesktopZoom(zoom, x, y, this.mobileZoomAnchor),
      commit: (zoom, x, y) => {
        this.mobilePinchSuppressUntil = Date.now() + 400;
        this.mobileZoomAnchor = null;
        this.commitDesktopZoom(zoom, x, y);
      },
      cancel: () => {
        this.mobilePinchSuppressUntil = Date.now() + 400;
        this.clearDesktopZoomPreview();
        this.restoreZoomAnchor(this.mobileZoomAnchor);
        this.mobileZoomAnchor = null;
        this.updateCurrentPage();
        this.resumeDesktopZoomWork();
      },
    });
    this.searchPanel = this.rootEl.createDiv({ cls: "lumen-search-panel" });
    this.outlinePanel = this.rootEl.createDiv({ cls: "lumen-outline-panel" });
    this.inspector = this.rootEl.createDiv({ cls: "lumen-inspector" });
    this.buildToolbar(file);
    this.buildSearchPanel();
    this.buildOutlinePanel();
    this.buildInspector();
    this.pagesEl.addEventListener("click", event => {
      if (this.suppressNextAnnotationClick || Date.now() < this.mobilePinchSuppressUntil) {
        this.suppressNextAnnotationClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const state = this.pageStateFromEvent(event);
      if (!state) return;
      const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".lumen-mark") : null;
      const annotation = mark?.dataset.annotationId ? this.index.get(mark.dataset.annotationId) : null;
      if (mark && annotation) {
        event.preventDefault();
        event.stopPropagation();
        this.openEditor(annotation, mark);
        return;
      }
      if (this.pageNotePlacement) {
        event.preventDefault();
        event.stopPropagation();
        this.placePageNote(event, state);
        return;
      }
      this.openDenseAnnotationAtPoint(event, state);
    });
    this.pagesEl.addEventListener("contextmenu", event => {
      if (Date.now() < this.ignoreContextMenuUntil) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (this.mobileRuntime) {
        this.cancelMobileLongPress();
      }
      const state = this.pageStateFromEvent(event);
      if (!state) return;
      const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".lumen-mark") : null;
      const annotation = mark?.dataset.annotationId ? this.index.get(mark.dataset.annotationId) : null;
      if (annotation) {
        if (this.mobileRuntime) {
          this.suppressNextAnnotationClick = true;
          window.setTimeout(() => { this.suppressNextAnnotationClick = false; }, 900);
        }
        event.preventDefault();
        event.stopPropagation();
        this.showAnnotationMenu(event, annotation);
      } else this.openDenseAnnotationMenuAtPoint(event, state);
    });
    this.pagesEl.addEventListener("pointerdown", event => {
      if (event.target instanceof Element && event.target.closest(".lumen-mark")) event.stopPropagation();
      if (this.mobileRuntime) this.beginMobileLongPress(event);
    });
    if (this.mobileRuntime) {
      this.pagesEl.addEventListener("pointermove", event => this.moveMobileLongPress(event), { passive: true });
      this.pagesEl.addEventListener("pointerup", event => this.endMobileLongPress(event.pointerId));
      this.pagesEl.addEventListener("pointercancel", event => this.endMobileLongPress(event.pointerId));
      this.scrollEl.addEventListener("pointerup", event => {
        this.endMobileLongPress(event.pointerId);
        this.scheduleMobileSelectionCapture(40);
      }, { passive: true });
      this.pagesEl.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".lumen-mark") : null;
        const annotation = mark?.dataset.annotationId ? this.index.get(mark.dataset.annotationId) : null;
        if (!mark || !annotation) return;
        event.preventDefault();
        this.openEditor(annotation, mark);
      });
    } else {
      this.scrollEl.addEventListener("mouseup", () => {
        // Pointerdown dismisses the old palette and clears its native range.
        // A noncollapsed range here therefore belongs to a fresh selection,
        // including a reverse drag over exactly the same text.
        this.captureSelection();
      });
    }
    this.scrollEl.addEventListener("scroll", () => {
      this.handleScrollActivity();
      window.cancelAnimationFrame(this.currentPageRaf);
      this.currentPageRaf = window.requestAnimationFrame(() => {
        this.updateCurrentPage();
        this.pumpPageMounts();
      });
    }, { passive: true });
    this.rootEl.addEventListener("pointerdown", event => {
      const target = event.target as Node;
      if (this.selectionPalette && !this.selectionPalette.contains(target)) {
        if (this.mobileRuntime) this.suppressNextSelectionCapture = true;
        this.closeSelectionPalette();
      }
      if (this.editor && !this.editor.contains(target) && !(target as Element).closest?.(".lumen-mark")) this.closeEditor();
    });
    if (this.mobileRuntime) {
      this.mobileLayoutWidth = this.rootEl.clientWidth;
      this.updateMobileViewportMetrics();
    }
  }

  private buildToolbar(file: TFile): void {
    this.toolbarEl.setAttribute("aria-label", `${file.name} PDF controls`);
    const primary = this.mobileRuntime
      ? this.toolbarEl.createDiv({ cls: "lumen-toolbar-primary" })
      : this.toolbarEl;

    const pageGroup = primary.createDiv({ cls: "lumen-control-group lumen-page-group" });
    pageGroup.append(iconButton("chevron-left", "Previous page", () => this.previousPage()));
    const pageIndicator = pageGroup.createDiv({ cls: "lumen-page-indicator" });
    const pageInput = pageIndicator.createEl("input", {
      cls: "lumen-page-input",
      attr: { type: "number", min: "1", value: "1", "aria-label": "Page number" },
    });
    pageInput.addEventListener("change", () => this.goToPage(Number(pageInput.value)));
    pageInput.addEventListener("focus", () => pageInput.select());
    pageInput.addEventListener("keydown", event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      this.goToPage(Number(pageInput.value));
      pageInput.blur();
    });
    pageIndicator.createSpan({ cls: "lumen-page-separator", text: "/" });
    const pageTotal = pageIndicator.createSpan({ cls: "lumen-page-total", text: "–" });
    pageGroup.append(iconButton("chevron-right", "Next page", () => this.nextPage()));

    const zoomGroup = primary.createDiv({ cls: "lumen-control-group lumen-zoom-group" });
    zoomGroup.append(iconButton("minus", "Zoom out", () => this.zoomOut()));
    const zoomLabel = zoomGroup.createSpan({ cls: "lumen-zoom-label", text: `${Math.round(this.zoom * 100)}%` });
    zoomGroup.append(iconButton("plus", "Zoom in", () => this.zoomIn()));

    const secondary = this.mobileRuntime
      ? this.toolbarEl.createDiv({ cls: "lumen-toolbar-secondary" })
      : this.toolbarEl;
    const actions = secondary.createDiv({ cls: "lumen-toolbar-actions" });
    if (this.mobileRuntime) {
      actions.id = `lumen-toolbar-actions-${++toolbarActionsSequence}`;
      this.toolbarActionsEl = actions;
      this.toolbarToggleButton = iconButton("chevron-up", "Hide PDF tools", () => {
        this.mobileToolbarCollapsed = !this.mobileToolbarCollapsed;
        if (this.documentHash) this.toolbarPreferences?.save(this.documentHash, this.mobileToolbarCollapsed);
        this.updateMobileToolbarState();
      });
      this.toolbarToggleButton.type = "button";
      this.toolbarToggleButton.addClass("lumen-toolbar-toggle");
      this.toolbarToggleButton.setAttribute("aria-controls", actions.id);
      primary.append(this.toolbarToggleButton);
      this.updateMobileToolbarState();
    }
    actions.append(iconButton("search", "Search PDF", () => this.toggleSearch()));
    this.outlineButton = iconButton("list-tree", "Table of contents", () => this.toggleOutline());
    this.outlineButton.removeAttribute("aria-label");
    this.outlineButton.createSpan({ cls: "lumen-visually-hidden", text: "Table of contents" });
    this.outlineButton.addClass("lumen-outline-button");
    this.outlineButton.hidden = true;
    this.outlineButton.setAttribute("aria-pressed", "false");
    actions.append(this.outlineButton);
    actions.append(iconButton("messages-square", "Annotations", () => this.toggleInspector()));
    this.pageNoteButton = iconButton("sticky-note", "Place a page note", () => this.togglePageNotePlacement());
    this.pageNoteButton.setAttribute("aria-pressed", "false");
    actions.append(this.pageNoteButton);
    this.themeButton = iconButton(this.theme === "light" ? "sun" : this.theme === "sepia" ? "coffee" : "moon", `PDF theme: ${this.theme}`, () => this.showThemeMenu());
    this.themeButton.addClass("lumen-theme-button");
    this.themeButton.dataset.theme = this.theme;
    actions.append(this.themeButton);

    this.pageInput = pageInput;
    this.pageTotal = pageTotal;
    this.zoomLabel = zoomLabel;
  }

  private updateMobileToolbarState(): void {
    const button = this.toolbarToggleButton;
    const actions = this.toolbarActionsEl;
    if (!button || !actions) return;
    // Remember the phone preference while a tablet layout exposes all tools.
    const collapsed = this.mobileToolbarCollapsed && this.mobileToolbarMediaQuery?.matches === false;
    if (collapsed && actions.contains(this.containerEl.ownerDocument.activeElement)) button.focus({ preventScroll: true });
    this.rootEl.classList.toggle("is-toolbar-collapsed", collapsed);
    button.setAttribute("aria-expanded", String(!collapsed));
    const label = collapsed ? "Show PDF tools" : "Hide PDF tools";
    button.setAttribute("aria-label", label);
    button.title = label;
    actions.inert = collapsed;
    actions.setAttribute("aria-hidden", String(collapsed));
  }

  private buildSearchPanel(): void {
    const header = this.searchPanel.createDiv({ cls: "lumen-panel-header" });
    header.createSpan({ text: "Find in PDF" });
    header.append(iconButton("x", "Close PDF search", () => this.toggleSearch()));
    const inputWrap = this.searchPanel.createDiv({ cls: "lumen-search-input-wrap" });
    setIcon(inputWrap.createSpan(), "search");
    this.searchInput = inputWrap.createEl("input", { attr: { type: "search", placeholder: "Search this PDF", "aria-label": "Search this PDF" } });
    this.searchResults = this.searchPanel.createDiv({ cls: "lumen-search-results" });
    let timer = 0;
    this.searchInput.addEventListener("input", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void this.runSearch(this.searchInput.value), 170);
    });
  }

  private buildOutlinePanel(): void {
    const headingId = `lumen-outline-heading-${++outlineHeadingSequence}`;
    this.outlinePanel.setAttribute("role", "region");
    this.outlinePanel.setAttribute("aria-labelledby", headingId);
    const header = this.outlinePanel.createDiv({ cls: "lumen-panel-header" });
    header.createSpan({ text: "Table of contents", attr: { id: headingId } });
    const close = iconButton("x", "Close table of contents", () => this.toggleOutline());
    close.removeAttribute("aria-label");
    close.createSpan({ cls: "lumen-visually-hidden", text: "Close table of contents" });
    header.append(close);
    const inputWrap = this.outlinePanel.createDiv({ cls: "lumen-search-input-wrap" });
    setIcon(inputWrap.createSpan(), "search");
    const label = inputWrap.createEl("label", { cls: "lumen-outline-search-label" });
    label.createSpan({ cls: "lumen-visually-hidden", text: "Filter table of contents" });
    this.outlineInput = label.createEl("input", {
      attr: { type: "search", placeholder: "Filter headings" },
    });
    this.outlineList = this.outlinePanel.createDiv({ cls: "lumen-outline-list", attr: { role: "tree" } });
    this.outlineInput.addEventListener("input", () => {
      window.clearTimeout(this.outlineFilterTimer);
      this.outlineFilterTimer = window.setTimeout(() => this.renderOutline(), 100);
    });
  }

  private async loadOutline(generation: number): Promise<void> {
    const document = this.pdfDocument;
    if (!document) return;
    try {
      const source = await document.getOutline();
      if (generation !== this.documentGeneration || document !== this.pdfDocument) return;
      this.outlineEntries = await resolvePdfOutline(document, source);
      if (generation !== this.documentGeneration || document !== this.pdfDocument) return;
      if (this.outlineButton) {
        this.outlineButton.hidden = this.outlineEntries.length === 0;
        const name = this.outlineButton.querySelector<HTMLElement>(".lumen-visually-hidden");
        if (name) name.textContent = `Table of contents, ${this.outlineEntries.length} headings`;
      }
      if (this.outlineEntries.length) void this.refineOutlineEntries(generation);
    } catch (error) {
      if (generation === this.documentGeneration) console.warn("Lumen could not load the PDF table of contents", error);
    }
  }

  private prioritizedOutlineEntries(): ResolvedOutlineEntry[] {
    const topLevel = this.outlineEntries.filter(entry => entry.depth === 0);
    if (!topLevel.length) return [];
    // Generated PDFs commonly leave front-matter destinations and the final
    // bibliography stale. Visit the last entry first, then alternate the
    // beginning and end without ever exceeding the fixed validation budget.
    const prioritized: ResolvedOutlineEntry[] = [];
    let first = 0;
    let last = topLevel.length - 1;
    while (first <= last && prioritized.length < OUTLINE_PRIORITY_VALIDATION_LIMIT) {
      if (last >= first) prioritized.push(topLevel[last--]);
      if (first <= last && prioritized.length < OUTLINE_PRIORITY_VALIDATION_LIMIT) prioritized.push(topLevel[first++]);
    }
    return prioritized;
  }

  private async refineOutlineEntries(generation: number): Promise<void> {
    const priority = this.prioritizedOutlineEntries();
    for (const entry of priority) {
      if (generation !== this.documentGeneration) return;
      await this.validateOutlineEntry(entry, generation);
      await new Promise<void>(resolve => window.setTimeout(resolve, OUTLINE_REFINEMENT_PAUSE_MS));
    }
    // Small and ordinary outlines can be completed cooperatively. Large
    // outlines remain lazy after their most useful top-level destinations so
    // a pathological table of contents cannot turn into a document scan.
    if (this.outlineEntries.length > OUTLINE_BACKGROUND_ENTRY_LIMIT) return;
    const priorityIds = new Set(priority.map(entry => entry.id));
    for (const entry of this.outlineEntries) {
      if (generation !== this.documentGeneration) return;
      if (!priorityIds.has(entry.id)) await this.validateOutlineEntry(entry, generation);
      await new Promise<void>(resolve => window.setTimeout(resolve, OUTLINE_REFINEMENT_PAUSE_MS));
    }
  }

  private validateOutlineEntry(entry: ResolvedOutlineEntry, generation: number): Promise<void> {
    if (entry.validation !== "unresolved") return Promise.resolve();
    const pending = this.outlineValidationTasks.get(entry.id);
    if (pending) return pending;
    const document = this.pdfDocument;
    if (!document) return Promise.resolve();
    const task = (async () => {
      const location = await findExactOutlineHeading(
        entry.title,
        entry.declaredPageNumber,
        document.numPages,
        async pageNumber => {
          if (generation !== this.documentGeneration || document !== this.pdfDocument) return null;
          try {
            return await this.getSearchablePageText(pageNumber);
          } catch {
            return null;
          }
        },
      );
      if (generation !== this.documentGeneration || document !== this.pdfDocument) return;
      cacheOutlineHeadingLocation(entry, location);
      this.scheduleOutlineRender();
    })().finally(() => {
      if (this.outlineValidationTasks.get(entry.id) === task) this.outlineValidationTasks.delete(entry.id);
    });
    this.outlineValidationTasks.set(entry.id, task);
    return task;
  }

  private scheduleOutlineRender(): void {
    if (!this.outlinePanel?.classList.contains("is-open") || this.outlineRenderRaf) return;
    this.outlineRenderRaf = window.requestAnimationFrame(() => {
      this.outlineRenderRaf = 0;
      this.renderOutline();
    });
  }

  private renderOutline(): void {
    if (!this.outlineList) return;
    const previousScrollTop = this.outlineList.scrollTop;
    this.outlineList.empty();
    this.outlineItemById.clear();
    const entries = filterOutlineEntries(this.outlineEntries, this.outlineInput?.value ?? "");
    if (!entries.length) {
      this.outlineList.createDiv({ cls: "lumen-empty", text: "No matching headings" });
      return;
    }
    const fragment = createFragment();
    const activeId = currentOutlineEntry(this.outlineEntries, this.currentPage)?.id ?? null;
    this.activeOutlineId = activeId;
    for (const entry of entries) {
      const button = fragment.createEl("button", {
        cls: "lumen-outline-item",
        attr: {
          role: "treeitem",
          "aria-level": String(entry.depth + 1),
        },
      });
      this.outlineItemById.set(entry.id, button);
      if (entry.id === activeId) {
        button.addClass("is-current");
        button.setAttribute("aria-current", "location");
      }
      button.style.setProperty("--lumen-outline-indent", `${Math.min(entry.depth, 12) * 14}px`);
      button.createSpan({ cls: "lumen-outline-title", text: entry.title });
      button.createSpan({
        cls: "lumen-outline-page",
        text: `p. ${entry.pageNumber}`,
      });
      button.addEventListener("click", () => void this.navigateToOutlineEntry(entry));
    }
    this.outlineList.append(fragment);
    this.outlineList.scrollTop = previousScrollTop;
  }

  private updateOutlineCurrent(): void {
    if (!this.outlinePanel?.classList.contains("is-open")) return;
    const nextId = currentOutlineEntry(this.outlineEntries, this.currentPage)?.id ?? null;
    if (nextId === this.activeOutlineId) return;
    const previous = this.activeOutlineId ? this.outlineItemById.get(this.activeOutlineId) : null;
    previous?.removeClass("is-current");
    previous?.removeAttribute("aria-current");
    this.activeOutlineId = nextId;
    const current = nextId ? this.outlineItemById.get(nextId) : null;
    current?.addClass("is-current");
    current?.setAttribute("aria-current", "location");
  }

  private focusCurrentOutlineItem(): void {
    const activeId = this.activeOutlineId;
    if (!activeId || !this.outlinePanel.classList.contains("is-open")) return;
    const item = this.outlineItemById.get(activeId);
    if (!item) return;
    this.outlineList.scrollTop = centeredOutlineScrollTop(
      item.offsetTop,
      item.offsetHeight,
      this.outlineList.clientHeight,
      this.outlineList.scrollHeight,
    );
  }

  private async navigateToOutlineEntry(entry: ResolvedOutlineEntry): Promise<void> {
    const generation = this.documentGeneration;
    const document = this.pdfDocument;
    if (!document) return;
    try {
      // Entries outside the bounded background pass are validated on demand.
      // This also joins an in-flight proactive check rather than extracting the
      // same nearby pages twice when the user clicks quickly after opening.
      await this.validateOutlineEntry(entry, generation);
      if (generation !== this.documentGeneration || document !== this.pdfDocument) return;
      const pageNumber = entry.pageNumber;
      const state = this.pages.get(pageNumber);
      if (!state) return;
      const page = state.page ?? await document.getPage(pageNumber);
      if (generation !== this.documentGeneration || document !== this.pdfDocument) return;
      const viewport = page.getViewport({ scale: this.zoom });
      state.page = page;
      this.sizePage(state, viewport.width / this.zoom, viewport.height / this.zoom);
      const offset = outlineDestinationOffset(entry.destination, viewport);
      this.currentPage = pageNumber;
      this.pageInput.value = String(pageNumber);
      this.updateOutlineCurrent();
      const rootRect = this.scrollEl.getBoundingClientRect();
      const shellRect = state.shell.getBoundingClientRect();
      const toolbarBottom = this.toolbarEl.getBoundingClientRect().bottom - rootRect.top;
      const clearance = Math.max(14, toolbarBottom + 8);
      const requestedOffset = entry.heading
        ? entry.heading.topRatio * shellRect.height
        : Math.min(offset.top, shellRect.height);
      // Keep enough of the target page in view to provide context. In
      // particular, a stale XYZ destination near the bottom must not align the
      // page's last lines with the top edge and make the next page look active.
      const visiblePageContext = Math.min(
        shellRect.height,
        Math.max(180, this.scrollEl.clientHeight * .55),
      );
      const framedOffset = Math.min(
        Math.max(0, requestedOffset),
        Math.max(0, shellRect.height - visiblePageContext),
      );
      const contextAnchor = Math.max(clearance, Math.min(160, this.scrollEl.clientHeight * .18));
      const top = this.scrollEl.scrollTop + shellRect.top - rootRect.top + framedOffset - contextAnchor;
      if (this.mobileRuntime && this.outlinePanel.classList.contains("is-open")) this.toggleOutline();
      this.scrollEl.scrollTo({ top: Math.max(0, top), left: this.scrollEl.scrollLeft, behavior: "smooth" });
    } catch (error) {
      if (generation === this.documentGeneration) console.warn(`Lumen could not open PDF heading on page ${entry.pageNumber}`, error);
    }
  }

  private showThemeMenu(): void {
    const button = this.themeButton;
    if (!button) return;
    const menu = new Menu();
    for (const [value, label, icon] of [
      ["light", "Light", "sun"],
      ["sepia", "Sepia", "coffee"],
      ["dark", "Dark", "moon"],
    ] as const) {
      menu.addItem(item => item
        .setTitle(label)
        .setIcon(icon)
        .setChecked(value === this.theme)
        .onClick(() => this.setTheme(value)));
    }
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 }, this.containerEl.ownerDocument);
  }

  private buildInspector(): void {
    const header = this.inspector.createDiv({ cls: "lumen-panel-header" });
    header.createSpan({ text: "Annotations" });
    this.annotationCount = header.createSpan({ cls: "lumen-count", text: "0" });
    header.append(iconButton("x", "Close annotations", () => this.toggleInspector()));
    const inputWrap = this.inspector.createDiv({ cls: "lumen-search-input-wrap" });
    setIcon(inputWrap.createSpan(), "search");
    this.inspectorQuery = inputWrap.createEl("input", { attr: { type: "search", placeholder: "Search annotations", "aria-label": "Search annotations" } });
    if (this.mobileRuntime) {
      this.inspectorQuery.addEventListener("focus", () => this.inspector.addClass("is-mobile-querying"));
      this.inspectorQuery.addEventListener("blur", () => {
        window.setTimeout(() => {
          if (this.containerEl.ownerDocument.activeElement !== this.inspectorQuery) {
            this.inspector.removeClass("is-mobile-querying");
          }
        }, 120);
      });
    }
    let queryTimer = 0;
    this.inspectorQuery.addEventListener("input", () => {
      window.clearTimeout(queryTimer);
      queryTimer = window.setTimeout(() => this.refreshInspector(), 120);
    });
    const filters = this.inspector.createDiv({ cls: "lumen-filter-row" });
    for (const [value, label] of [["all", "All"], ["highlights", "Highlights"], ["notes", "Notes"]] as const) {
      const button = filters.createEl("button", { text: label });
      button.classList.toggle("is-active", value === "all");
      button.addEventListener("click", () => {
        this.activeFilter = value;
        filters.querySelectorAll("button").forEach(item => item.classList.toggle("is-active", item === button));
        this.refreshInspector();
      });
    }
    const options = this.inspector.createDiv({ cls: "lumen-inspector-options" });
    const colorFilters = options.createDiv({ cls: "lumen-inspector-colors", attr: { "aria-label": "Filter annotations by colour" } });
    const allColors = colorFilters.createEl("button", { cls: "lumen-all-colors is-active", text: "All", attr: { "aria-label": "Show all colours" } });
    const colorButtons: HTMLButtonElement[] = [allColors];
    allColors.addEventListener("click", () => {
      this.activeColor = "all";
      colorButtons.forEach(button => button.classList.toggle("is-active", button === allColors));
      this.refreshInspector();
    });
    for (const color of MARK_COLORS) {
      const button = colorFilters.createEl("button", { cls: "lumen-color-chip", attr: { "aria-label": `Show ${color} annotations` } });
      button.style.setProperty("--mark-color", color);
      button.addEventListener("click", () => {
        this.activeColor = color;
        colorButtons.forEach(item => item.classList.toggle("is-active", item === button));
        this.refreshInspector();
      });
      colorButtons.push(button);
    }
    const sort = options.createEl("select", { cls: "lumen-inspector-sort", attr: { "aria-label": "Sort annotations" } });
    sort.createEl("option", { value: "newest", text: "Newest" });
    sort.createEl("option", { value: "oldest", text: "Oldest" });
    sort.createEl("option", { value: "page", text: "Page" });
    sort.value = this.inspectorSort;
    sort.addEventListener("change", () => {
      this.inspectorSort = sort.value as typeof this.inspectorSort;
      this.refreshInspector();
    });
    this.inspectorList = this.inspector.createDiv({ cls: "lumen-inspector-list" });
    this.inspectorList.addEventListener("scroll", () => {
      window.cancelAnimationFrame(this.inspectorRaf);
      this.inspectorRaf = window.requestAnimationFrame(() => this.renderInspectorWindow());
    }, { passive: true });
  }

  private async buildPages(generation: number): Promise<void> {
    if (!this.pdfDocument || generation !== this.documentGeneration) return;
    const first = await this.pdfDocument.getPage(1);
    if (generation !== this.documentGeneration) return;
    const firstViewport = first.getViewport({ scale: 1 });
    this.baselineWidth = firstViewport.width;
    this.baselineHeight = firstViewport.height;
    if (this.mobileRuntime && this.mobileFitMode) {
      this.zoom = this.mobileFitZoom();
      this.rootEl.style.setProperty("--lumen-zoom", String(this.zoom));
      this.rootEl.dataset.zoom = String(this.zoom);
      this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    }
    this.pagesEl.style.setProperty("--lumen-page-width", `${this.baselineWidth}px`);
    this.pagesEl.style.setProperty("--lumen-page-height", `${this.baselineHeight}px`);
    const pageCount = this.pdfDocument.numPages;
    this.pageTotal.textContent = String(pageCount);
    this.observer = new IntersectionObserver(entries => {
      if (generation !== this.documentGeneration) return;
      for (const entry of entries) {
        const state = this.pages.get(Number((entry.target as HTMLElement).dataset.page));
        if (!state) continue;
        if (entry.isIntersecting) {
          state.wanted = true;
          this.wantedPages.add(state);
          state.visibleRatio = entry.intersectionRatio;
          if (state.unmountTimer) window.clearTimeout(state.unmountTimer);
          this.schedulePageMount(state);
        } else {
          state.wanted = false;
          this.wantedPages.delete(state);
          state.visibleRatio = 0;
          this.cancelPendingTextLayer(state);
          if (state.rendering) this.cancelPageRender(state);
          if (state.mounted) {
            state.unmountTimer = window.setTimeout(() => this.unmountIfFar(state), PAGE_UNMOUNT_DELAY_MS);
          }
        }
      }
      this.pumpPageMounts();
    }, { root: this.scrollEl, rootMargin: this.mobileRuntime ? MOBILE_PAGE_PREFETCH_MARGIN : PAGE_PREFETCH_MARGIN, threshold: [0.01, 0.5] });

    const pageBatchSize = this.mobileRuntime ? MOBILE_PAGE_BUILD_BATCH : PAGE_BUILD_BATCH;
    let fragment = createFragment();
    const batch: HTMLElement[] = [];
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      if (generation !== this.documentGeneration) return;
      const shell = createDiv({ cls: "lumen-page" });
      shell.dataset.page = String(pageNumber);
      const state: PageState = {
        pageNumber, shell, stage: null, canvasHost: null, searchHost: null, textHost: null, markHost: null,
        mounted: false, rendering: false, canvasReady: false, canvasDetailReady: false,
        textReady: false, textRendering: false, wanted: false, visibleRatio: 0,
        renderedPixelRatio: 0, renderGeneration: 0, textGeneration: 0, markGeneration: 0,
      };
      this.pages.set(pageNumber, state);
      fragment.append(shell);
      batch.push(shell);
      if (batch.length >= pageBatchSize || pageNumber === pageCount) {
        this.pagesEl.append(fragment);
        for (const page of batch) this.observer.observe(page);
        fragment = createFragment();
        batch.length = 0;
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
        if (generation !== this.documentGeneration) return;
      }
    }
  }

  private sizePage(state: PageState, width: number, height: number): void {
    state.shell.style.setProperty("--lumen-page-width", `${width}px`);
    state.shell.style.setProperty("--lumen-page-height", `${height}px`);
  }

  private pageStateFromEvent(event: Event): PageState | null {
    const target = event.target instanceof Element ? event.target : null;
    const shell = target?.closest<HTMLElement>(".lumen-page");
    return shell ? this.pages.get(Number(shell.dataset.page)) ?? null : null;
  }

  private ensurePageLayers(state: PageState): void {
    if (state.stage) return;
    state.stage = state.shell.createDiv({ cls: "lumen-page-stage" });
    state.canvasHost = state.stage.createDiv({ cls: "lumen-canvas-layer" });
    state.searchHost = state.stage.createDiv({ cls: "lumen-search-layer" });
    state.textHost = state.stage.createDiv({ cls: "lumen-text-layer" });
    state.markHost = state.stage.createDiv({ cls: "lumen-mark-layer" });
  }

  private releasePageLayers(state: PageState): void {
    state.shell.querySelectorAll("canvas").forEach(canvas => {
      canvas.width = 0;
      canvas.height = 0;
    });
    state.shell.empty();
    state.stage = null;
    state.canvasHost = null;
    state.searchHost = null;
    state.textHost = null;
    state.markHost = null;
    state.searchTextRuns = undefined;
    state.quoteTextRuns = undefined;
    state.quoteRangeVersion = undefined;
  }

  private releaseCanvases(host: HTMLElement): void {
    host.querySelectorAll("canvas").forEach(canvas => {
      canvas.width = 0;
      canvas.height = 0;
    });
  }

  private schedulePageMount(state: PageState): void {
    if (!state.canvasReady && !state.rendering) this.restoreCachedCanvas(state);
    if (state.rendering || this.queuedPageMounts.has(state) || !this.pageNeedsCanvasWork(state)) {
      if (!this.isScrolling && state.canvasReady) this.scheduleTextLayer(state);
      return;
    }
    this.queuedPageMounts.add(state);
    this.pendingPageMounts.push(state);
    this.pumpPageMounts();
  }

  private pageNeedsCanvasWork(state: PageState): boolean {
    if (this.mobileSuspended || this.desktopZoomPreview !== null) return false;
    // While a reading-pace scroll is moving, blank pages may receive their
    // low-resolution preview; sharper detail still waits for scrolling to stop.
    if (this.isScrolling) {
      if (this.fastScrolling) return false;
      return !state.canvasReady || (!state.canvasDetailReady && this.detailAffordableWhileScrolling());
    }
    if (performance.now() < this.pagePreviewReadyAt) return false;
    return !state.canvasReady
      || (!this.isScrolling && performance.now() >= this.pageDetailReadyAt && !state.canvasDetailReady);
  }

  private pumpPageMounts(): void {
    let viewportRect: DOMRect | null = null;
    while (this.activePageMounts < MAX_CONCURRENT_PAGE_MOUNTS && this.pendingPageMounts.length) {
      let bestIndex = -1;
      let bestPriority = Number.POSITIVE_INFINITY;
      for (let index = 0; index < this.pendingPageMounts.length; index++) {
        const candidate = this.pendingPageMounts[index];
        if (!candidate.wanted || candidate.rendering || !this.pageNeedsCanvasWork(candidate)) continue;
        const delta = candidate.pageNumber - this.currentPage;
        const behind = (this.scrollDirection > 0 && delta < 0) || (this.scrollDirection < 0 && delta > 0);
        // Prefetched pages share the observer's ratio with visible ones, so
        // check the real viewport to keep on-screen pages first in line.
        viewportRect ??= this.scrollEl.getBoundingClientRect();
        const rect = candidate.shell.getBoundingClientRect();
        const offscreen = rect.bottom <= viewportRect.top || rect.top >= viewportRect.bottom;
        const priority = Math.abs(delta) * 10 + (behind ? 4 : 0) + (offscreen ? 40 : 0) - candidate.visibleRatio * 20;
        if (priority < bestPriority) {
          bestPriority = priority;
          bestIndex = index;
        }
      }
      if (bestIndex < 0) {
        for (const stale of this.pendingPageMounts) this.queuedPageMounts.delete(stale);
        this.pendingPageMounts.length = 0;
        return;
      }
      const [state] = this.pendingPageMounts.splice(bestIndex, 1);
      this.queuedPageMounts.delete(state);
      if (!state.wanted || state.rendering || !this.pdfDocument || !this.pageNeedsCanvasWork(state)) continue;
      this.activePageMounts++;
      void this.mountPage(state).catch(error => {
        if (errorName(error) !== "RenderingCancelledException") {
          console.warn(`Lumen could not render PDF page ${state.pageNumber}`, error);
        }
      }).finally(() => {
        this.activePageMounts--;
        this.pumpPageMounts();
      });
    }
  }

  private async mountPage(state: PageState, force = false): Promise<void> {
    if (!this.pdfDocument || this.mobileSuspended || this.desktopZoomPreview !== null || state.rendering || (!force && !state.wanted)) return;
    if (!state.canvasReady) this.restoreCachedCanvas(state, force);
    if (!force && !this.pageNeedsCanvasWork(state)) {
      if (!this.isScrolling) this.scheduleTextLayer(state);
      return;
    }
    state.rendering = true;
    state.mounted = true;
    this.mountedPages.add(state);
    this.ensurePageLayers(state);
    const canvasHost = state.canvasHost;
    if (!canvasHost) {
      state.rendering = false;
      return;
    }
    const generation = ++state.renderGeneration;
    try {
      const page = state.page ?? await this.pdfDocument.getPage(state.pageNumber);
      if (this.mobileSuspended || this.desktopZoomPreview !== null || !state.mounted || generation !== state.renderGeneration || (!force && !state.wanted)) return;
      state.page = page;
      if (!force && !this.pageNeedsCanvasWork(state)) return;
      const cssViewport = page.getViewport({ scale: this.zoom });
      this.sizePage(state, cssViewport.width / this.zoom, cssViewport.height / this.zoom);
      const fullDetail = force || (this.isScrolling
        ? !this.fastScrolling && this.detailAffordableWhileScrolling()
        : performance.now() >= this.pageDetailReadyAt);
      const deviceDpr = Math.max(1, window.devicePixelRatio || 1);
      const requestedDpr = fullDetail ? deviceDpr : Math.min(deviceDpr, SCROLL_PREVIEW_DPR);
      const desiredPixels = cssViewport.width * cssViewport.height * requestedDpr * requestedDpr;
      const canvasPixelLimit = this.mobileRuntime ? MOBILE_MAX_CANVAS_PIXELS : MAX_CANVAS_PIXELS;
      const pixelFactor = desiredPixels > canvasPixelLimit ? Math.sqrt(canvasPixelLimit / desiredPixels) : 1;
      const targetPixelRatio = requestedDpr * pixelFactor;
      if (state.canvasReady && state.renderedPixelRatio >= targetPixelRatio * .98) {
        state.canvasDetailReady ||= fullDetail;
        return;
      }
      const renderViewport = page.getViewport({ scale: this.zoom * targetPixelRatio });
      const canvas = createEl("canvas");
      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      canvas.style.width = `${cssViewport.width}px`;
      canvas.style.height = `${cssViewport.height}px`;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) {
        canvas.width = 0;
        canvas.height = 0;
        throw new Error("Canvas 2D context is unavailable");
      }
      const hadReadyCanvas = state.canvasReady;
      if (!hadReadyCanvas) canvasHost.replaceChildren(canvas);
      let renderTask: RenderTask | undefined;
      let rendered = false;
      try {
        const renderStarted = performance.now();
        const task = page.render({ canvasContext: context, viewport: renderViewport });
        renderTask = task;
        state.renderTask = task;
        // PDF.js asks before starting and between its ~15 ms drawing slices.
        // Yield a frame only after this render has actually held the main
        // thread; light pages then finish without waiting a frame to start,
        // while long renders are still split across frames.
        let sliceStarted = performance.now();
        task.onContinue = (resume: () => void) => {
          if (!state.mounted || generation !== state.renderGeneration || (!force && !state.wanted)) {
            task.cancel();
            return;
          }
          const proceed = () => {
            sliceStarted = performance.now();
            if (state.mounted && generation === state.renderGeneration && (force || state.wanted)) resume();
            else task.cancel();
          };
          if (performance.now() - sliceStarted < RENDER_SLICE_YIELD_MS) void Promise.resolve().then(proceed);
          else window.requestAnimationFrame(proceed);
        };
        await task.promise;
        rendered = true;
        this.recordRenderCost(fullDetail, performance.now() - renderStarted);
      } catch (error) {
        if (errorName(error) !== "RenderingCancelledException") throw error;
      } finally {
        if (state.renderTask === renderTask) state.renderTask = undefined;
        if (!rendered || !state.mounted || generation !== state.renderGeneration || (!force && !state.wanted)) {
          canvas.width = 0;
          canvas.height = 0;
          canvas.remove();
        }
      }
      if (!rendered || !state.mounted || generation !== state.renderGeneration || (!force && !state.wanted)) {
        if (!hadReadyCanvas) {
          canvas.width = 0;
          canvas.height = 0;
          canvas.remove();
          state.canvasReady = false;
        }
        return;
      }
      if (hadReadyCanvas) {
        this.releaseCanvases(canvasHost);
        canvasHost.replaceChildren(canvas);
      }
      state.canvasReady = true;
      state.canvasDetailReady = fullDetail;
      state.renderedPixelRatio = targetPixelRatio;
      this.renderSearchMarks(state.pageNumber);
      this.renderMarks(state.pageNumber);
    } finally {
      state.rendering = false;
      if (state.wanted && generation !== state.renderGeneration) this.schedulePageMount(state);
      if (!this.isScrolling && state.canvasReady && (force || state.wanted)) this.scheduleTextLayer(state);
    }
  }

  private scheduleTextLayer(state: PageState): void {
    if (this.mobileSuspended || this.desktopZoomPreview !== null || this.isScrolling || !state.wanted || !state.mounted || !state.canvasReady || state.textReady || state.textRendering || state.textTimer) return;
    if (!this.isPageActuallyVisible(state)) return;
    const remainingDetailDelay = Math.max(0, this.pageDetailReadyAt - performance.now());
    state.textTimer = window.setTimeout(() => {
      state.textTimer = undefined;
      void this.renderTextLayer(state);
    }, Math.ceil(remainingDetailDelay) + TEXT_LAYER_IDLE_DELAY_MS);
  }

  private isPageActuallyVisible(state: PageState): boolean {
    const pageRect = state.shell.getBoundingClientRect();
    const rootRect = this.scrollEl.getBoundingClientRect();
    return pageRect.bottom > rootRect.top && pageRect.top < rootRect.bottom;
  }

  private async renderTextLayer(state: PageState): Promise<void> {
    if (this.mobileSuspended || this.desktopZoomPreview !== null || this.isScrolling || !state.wanted || !state.mounted || !state.page || !state.textHost || state.textReady || state.textRendering) return;
    const generation = ++state.textGeneration;
    state.textRendering = true;
    const textHost = state.textHost;
    try {
      const page = state.page;
      const cssViewport = page.getViewport({ scale: this.zoom });
      const textContent = await page.getTextContent();
      if (this.isScrolling || !state.wanted || !state.mounted || generation !== state.textGeneration) return;
      // TextLayer positions glyph runs as percentages but deliberately leaves
      // font sizes and its own dimensions in terms of PDF.js's scale variable.
      // Without this value the invisible selection layer stayed near its
      // browser-default size, so caret offsets and quotes changed with zoom and
      // no longer matched the visible canvas text.
      textHost.style.setProperty("--scale-factor", String(cssViewport.scale));
      textHost.empty();
      const { TextLayer } = await import("pdfjs-dist/build/pdf.mjs");
      if (this.desktopZoomPreview !== null || this.isScrolling || !state.wanted || !state.mounted || generation !== state.textGeneration) return;
      const textLayer = new TextLayer({
        textContentSource: textContent,
        container: textHost,
        viewport: cssViewport,
      });
      state.textTask = textLayer;
      try {
        await textLayer.render();
        if (!this.isScrolling && state.wanted && state.mounted && generation === state.textGeneration) {
          this.fitTextLayerToGlyphs(textLayer, textContent.items.filter(isPdfTextItem));
          state.searchTextRuns = this.buildSearchTextRuns(textLayer);
          state.quoteTextRuns = buildQuoteTextRuns(textContent.items.filter(isPdfTextItem))
            .map((run, index) => ({ ...run, element: textLayer.textDivs[index] }))
            .filter(run => run.element?.isConnected && run.element.textContent === run.text);
          state.quoteRangeVersion = quoteRangeVersionForItems(textContent.items.filter(isPdfTextItem));
          state.textReady = true;
          // Initial search marks use cheap PDF-item estimates so searching a
          // large document never builds every text layer. Once a visible page
          // has its normal selectable layer, replace those estimates with
          // exact DOM Range geometry for proportional fonts and every zoom.
          this.renderSearchMarks(state.pageNumber);
        }
      } finally {
        if (state.textTask === textLayer) state.textTask = undefined;
      }
    } catch { /* malformed or cancelled text layers should not block the page */ }
    finally {
      state.textRendering = false;
      if (!this.isScrolling && state.wanted && !state.textReady && generation !== state.textGeneration) {
        this.scheduleTextLayer(state);
      }
    }
  }

  private cancelPendingTextLayer(state: PageState): void {
    if (state.textTimer) window.clearTimeout(state.textTimer);
    state.textTimer = undefined;
    if (!state.textRendering) return;
    state.textGeneration++;
    state.textTask?.cancel?.();
    state.textTask = undefined;
    state.textReady = false;
    state.searchTextRuns = undefined;
    state.quoteTextRuns = undefined;
    state.quoteRangeVersion = undefined;
    state.textHost?.empty();
  }

  /**
   * Align each word of the invisible selection layer with the painted glyphs
   * (see text-fit.ts). Only geometry changes: every span keeps its exact text,
   * so quotes, offsets, search runs and highlight extension are unaffected.
   */
  private fitTextLayerToGlyphs(textLayer: TextLayer, items: TextItem[]): void {
    const divs = textLayer.textDivs;
    const count = Math.min(divs.length, items.length);
    if (!count) return;
    const context = this.textFitContext ??= createEl("canvas").getContext("2d");
    if (!context) return;
    let font = "";
    for (let index = 0; index < count; index++) {
      const item = items[index] as TextItem & { lumenGlyphX?: ArrayLike<number> };
      const div = divs[index];
      const node = div?.firstChild;
      if (!item.lumenGlyphX || !div?.isConnected || !node || node.nodeType !== 3 || div.childNodes.length !== 1
        || node.textContent !== item.str || !div.style.transform.includes("scaleX")) continue;
      const segments = textFitSegments(item.str, item.lumenGlyphX);
      if (!segments) continue;
      const family = div.style.fontFamily;
      if (!family) continue;
      const nextFont = `${TEXT_FIT_MEASURE_PX}px ${family}`;
      if (nextFont !== font) context.font = font = nextFont;
      const total = context.measureText(item.str).width;
      if (!(total > 0)) continue;
      const doc = div.ownerDocument;
      const fragment = doc.createDocumentFragment();
      let fitted = false;
      for (const segment of segments) {
        const text = item.str.slice(segment.start, segment.end);
        const spacing = fitLetterSpacing(context.measureText(text).width, (segment.to - segment.from) * total, text.length, TEXT_FIT_MEASURE_PX);
        if (Math.abs(spacing) < .002 || Math.abs(spacing) > 2) {
          fragment.append(text);
          continue;
        }
        const span = doc.createElement("span");
        span.className = "lumen-text-fit";
        span.style.letterSpacing = `${spacing.toFixed(4)}em`;
        span.textContent = text;
        fragment.append(span);
        fitted = true;
      }
      if (fitted) div.replaceChildren(fragment);
    }
  }

  private buildSearchTextRuns(textLayer: TextLayer): SearchTextRun[] {
    const elements = textLayer.textDivs;
    const sourceItems = textLayer.textContentItemsStr;
    if (!elements.length || !sourceItems.length) return [];
    const runs: SearchTextRun[] = [];
    let documentOffset = 0;
    const count = Math.min(elements.length, sourceItems.length);
    for (let index = 0; index < count; index++) {
      const source = normalizeSearchText(sourceItems[index] ?? "");
      if (!source.text) continue;
      if (documentOffset) documentOffset++;
      const start = documentOffset;
      documentOffset += source.text.length;
      const element = elements[index];
      if (!element || !element.isConnected) continue;
      const rendered = normalizeSearchText(element.textContent ?? "");
      if (rendered.text !== source.text) continue;
      runs.push({
        start,
        end: documentOffset,
        element,
        charStarts: rendered.charStarts,
        charEnds: rendered.charEnds,
      });
    }
    return runs;
  }

  private cancelPageRender(state: PageState): void {
    if (!state.renderTask) return;
    state.renderGeneration++;
    state.renderTask.cancel?.();
    state.renderTask = undefined;
  }

  private unmountIfFar(state: PageState): void {
    if (state.wanted || !state.mounted) return;
    this.cancelPageRender(state);
    this.cancelPendingTextLayer(state);
    try { state.page?.cleanup?.(); } catch { /* page resources may already be released */ }
    state.page = undefined;
    state.renderGeneration++;
    state.textGeneration++;
    state.markGeneration++;
    if (state.markFrame) window.cancelAnimationFrame(state.markFrame);
    if (state.canvasReady) this.cachePageCanvas(state);
    this.releasePageLayers(state);
    state.markHitGrid = undefined;
    state.markWideHits = undefined;
    state.mounted = false;
    state.canvasReady = false;
    state.canvasDetailReady = false;
    state.textReady = false;
    state.renderedPixelRatio = 0;
    this.mountedPages.delete(state);
  }

  private cachePageCanvas(state: PageState): void {
    const budget = this.mobileRuntime ? MOBILE_PAGE_CANVAS_CACHE_PIXELS : PAGE_CANVAS_CACHE_PIXELS;
    const canvas = state.canvasHost?.querySelector("canvas");
    if (!canvas) return;
    const pixels = canvas.width * canvas.height;
    if (pixels <= 1 || pixels > budget) return;
    // Detach it before the page layers are released, which zeroes every
    // canvas still inside the page.
    canvas.remove();
    this.dropCachedCanvas(state.pageNumber);
    this.pageCanvasCache.set(state.pageNumber, {
      canvas,
      zoom: this.zoom,
      pixelRatio: state.renderedPixelRatio,
      detail: state.canvasDetailReady,
      pixels,
    });
    this.pageCanvasCachePixels += pixels;
    // Map order is insertion order, so the first entries are the least recent.
    for (const pageNumber of this.pageCanvasCache.keys()) {
      if (this.pageCanvasCachePixels <= budget) break;
      this.dropCachedCanvas(pageNumber);
    }
  }

  private dropCachedCanvas(pageNumber: number): void {
    const entry = this.pageCanvasCache.get(pageNumber);
    if (!entry) return;
    this.pageCanvasCache.delete(pageNumber);
    this.pageCanvasCachePixels -= entry.pixels;
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }

  private clearPageCanvasCache(): void {
    for (const pageNumber of Array.from(this.pageCanvasCache.keys())) this.dropCachedCanvas(pageNumber);
    this.pageCanvasCachePixels = 0;
  }

  /** Put a recently unmounted page's finished canvas back without re-rendering it. */
  private restoreCachedCanvas(state: PageState, force = false): boolean {
    const entry = this.pageCanvasCache.get(state.pageNumber);
    if (!entry || state.canvasReady || state.rendering) return false;
    if (entry.zoom !== this.zoom) {
      this.dropCachedCanvas(state.pageNumber);
      return false;
    }
    const document = this.pdfDocument;
    if (!document || this.mobileSuspended || this.desktopZoomPreview !== null || (!force && !state.wanted)) return false;
    this.pageCanvasCache.delete(state.pageNumber);
    this.pageCanvasCachePixels -= entry.pixels;
    if (state.unmountTimer) window.clearTimeout(state.unmountTimer);
    state.mounted = true;
    this.mountedPages.add(state);
    this.ensurePageLayers(state);
    state.canvasHost?.replaceChildren(entry.canvas);
    state.canvasReady = true;
    state.canvasDetailReady = entry.detail;
    state.renderedPixelRatio = entry.pixelRatio;
    this.renderSearchMarks(state.pageNumber);
    this.renderMarks(state.pageNumber);
    if (!state.page) {
      // PDF.js keeps page proxies, so this resolves quickly. The text layer
      // and later detail renders need it.
      void document.getPage(state.pageNumber).then(page => {
        if (document !== this.pdfDocument || !state.mounted || state.page) return;
        state.page = page;
        if (!this.isScrolling && state.wanted) this.scheduleTextLayer(state);
      }, () => { /* the page renders normally on its next mount */ });
    }
    return true;
  }

  private beginDesktopZoom(): void {
    this.desktopZoomPreview = this.zoom;
    this.rootEl.style.setProperty("--lumen-render-zoom", String(this.zoom));
    this.rootEl.classList.add("is-zooming");
    this.closeSelectionPalette();
    this.closeEditor();
    for (const state of this.mountedPages) {
      this.cancelPendingTextLayer(state);
      this.cancelPageRender(state);
    }
  }

  private captureZoomAnchor(clientX: number, clientY: number): ZoomAnchor | null {
    // Page shells stay laid out throughout the preview. A binary lookup also
    // works over unmounted pages and avoids scanning a large document per frame.
    let low = 1;
    let high = this.pages.size;
    let page = 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const shell = this.pages.get(middle)?.shell;
      if (!shell) return null;
      if (shell.getBoundingClientRect().top <= clientY) {
        page = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    const shellRect = this.pages.get(page)?.shell.getBoundingClientRect();
    if (!shellRect?.width || !shellRect.height) return null;
    const rootRect = this.scrollEl.getBoundingClientRect();
    return {
      page,
      xRatio: (clientX - shellRect.left) / shellRect.width,
      yRatio: (clientY - shellRect.top) / shellRect.height,
      viewportX: clientX - rootRect.left,
      viewportY: clientY - rootRect.top,
    };
  }

  private captureReadingZoomAnchor(): ZoomAnchor | null {
    if (!this.readerReady || !this.pdfDocument || !this.pages.size) return null;
    const rect = this.scrollEl.getBoundingClientRect();
    const viewportOffset = clamp(
      this.scrollEl.clientHeight * CURRENT_PAGE_VIEWPORT_FRACTION,
      CURRENT_PAGE_MIN_OFFSET,
      CURRENT_PAGE_MAX_OFFSET,
    );
    // Match the point used by updateCurrentPage so button and shortcut zoom
    // retain both the visible page and the reader's position within it.
    return this.captureZoomAnchor(rect.left + this.scrollEl.clientWidth / 2,
      rect.top + Math.max(viewportOffset, this.mobileDocumentClearance)
        + (this.mobileRuntime ? MOBILE_PAGE_BOUNDARY_TOLERANCE : 0));
  }

  private restoreZoomAnchor(anchor: ZoomAnchor | null): void {
    if (!anchor) return;
    const shellRect = this.pages.get(anchor.page)?.shell.getBoundingClientRect();
    if (!shellRect) return;
    const rootRect = this.scrollEl.getBoundingClientRect();
    this.scrollEl.scrollTo({
      top: this.scrollEl.scrollTop + shellRect.top + anchor.yRatio * shellRect.height - rootRect.top - anchor.viewportY,
      left: this.scrollEl.scrollLeft + shellRect.left + anchor.xRatio * shellRect.width - rootRect.left - anchor.viewportX,
      behavior: "instant",
    });
  }

  private previewDesktopZoom(zoom: number, clientX: number, clientY: number, pinchAnchor?: ZoomAnchor | null): void {
    const viewport = pinchAnchor ? this.scrollEl.getBoundingClientRect() : null;
    const anchor = pinchAnchor && viewport ? { ...pinchAnchor, viewportX: clientX - viewport.left, viewportY: clientY - viewport.top }
      : this.captureZoomAnchor(clientX, clientY);
    this.desktopZoomPreview = zoom;
    this.rootEl.style.setProperty("--lumen-zoom", String(zoom));
    this.rootEl.dataset.zoom = String(zoom);
    this.rootEl.style.setProperty("--lumen-zoom-preview", String(zoom / this.zoom));
    this.zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    this.restoreZoomAnchor(anchor);
  }

  private clearDesktopZoomPreview(): void {
    this.desktopZoomPreview = null;
    this.rootEl?.classList.remove("is-zooming");
    this.rootEl?.style.removeProperty("--lumen-render-zoom");
    this.rootEl?.style.removeProperty("--lumen-zoom-preview");
    this.rootEl?.style.setProperty("--lumen-zoom", String(this.zoom));
    if (this.rootEl) this.rootEl.dataset.zoom = String(this.zoom);
    if (this.zoomLabel) this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
  }

  private commitDesktopZoom(zoom: number, clientX: number, clientY: number): void {
    const changed = zoom !== this.zoom;
    const anchor = this.captureZoomAnchor(clientX, clientY);
    this.clearDesktopZoomPreview();
    void this.setZoom(zoom, this.mobileRuntime && !changed, false);
    this.restoreZoomAnchor(anchor);
    this.updateCurrentPage();
    if (!changed) {
      this.rootEl.dispatchEvent(new Event("lumen-zoom-change"));
    }
    this.resumeDesktopZoomWork();
  }

  private resumeDesktopZoomWork(): void {
    if (!this.readerReady || !this.pdfDocument) return;
    for (const state of this.pages.values()) if (state.wanted) this.schedulePageMount(state);
    this.pumpPageMounts();
  }

  private async setZoom(value: number, preserveMobileFit = false, preserveViewport = true): Promise<void> {
    if (!Number.isFinite(value)) return;
    const anchor = preserveViewport ? this.captureReadingZoomAnchor() : null;
    const hadDesktopPreview = this.desktopZoomPreview !== null;
    this.desktopZoom?.cancel();
    this.mobileZoom?.cancel();
    if (this.mobileRuntime && !preserveMobileFit) this.mobileFitMode = false;
    const rounded = this.mobileRuntime ? Math.round(value * 20) / 20 : Math.round(value * 100) / 100;
    const target = clamp(rounded, this.minimumZoom(), 4);
    if (target === this.zoom) {
      this.restoreZoomAnchor(anchor);
      if (anchor) this.updateCurrentPage();
      if (hadDesktopPreview) this.resumeDesktopZoomWork();
      return;
    }
    this.zoom = target;
    this.rootEl.style.setProperty("--lumen-zoom", String(this.zoom));
    this.rootEl.dataset.zoom = String(this.zoom);
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.restoreZoomAnchor(anchor);
    if (anchor) this.updateCurrentPage();
    this.clearPageCanvasCache();
    for (const state of Array.from(this.mountedPages)) {
      this.cancelPageRender(state);
      this.cancelPendingTextLayer(state);
      try { state.page?.cleanup?.(); } catch { /* page resources may already be released */ }
      state.renderGeneration++;
      state.textGeneration++;
      state.markGeneration++;
      if (state.markFrame) window.cancelAnimationFrame(state.markFrame);
      this.releasePageLayers(state);
      state.mounted = false;
      state.rendering = false;
      state.canvasReady = false;
      state.canvasDetailReady = false;
      state.textReady = false;
      state.renderedPixelRatio = 0;
      this.mountedPages.delete(state);
      if (state.wanted) this.schedulePageMount(state);
    }
    this.pumpPageMounts();
    if (hadDesktopPreview) this.resumeDesktopZoomWork();
    // Zoom can leave scroll offsets unchanged, including at a page boundary.
    // Buttons, hotkeys and gestures all need to save their precise final scale.
    this.rootEl.dispatchEvent(new Event("lumen-zoom-change"));
    this.scheduleSelectionPalettePosition();
  }

  setTheme(theme: PdfTheme): void {
    const changed = this.theme !== theme;
    this.theme = theme;
    const appAccent = this.getAppAccentColor();
    if (appAccent) this.rootEl.style.setProperty("--lumen-accent", appAccent);
    this.rootEl.classList.remove("theme-light", "theme-sepia", "theme-dark");
    this.rootEl.classList.add(`theme-${theme}`);
    if (this.themeButton) {
      this.themeButton.dataset.theme = theme;
      this.themeButton.setAttribute("aria-label", `PDF theme: ${theme}`);
      setIcon(this.themeButton, theme === "light" ? "sun" : theme === "sepia" ? "coffee" : "moon");
    }
    this.syncDetachedTheme(this.selectionPalette);
    this.syncDetachedTheme(this.editor);
    if (changed) this.onThemeChange?.(theme);
  }

  setShowPrintedPageNumbers(show: boolean): void {
    if (this.showPrintedPageNumbers === show) return;
    this.showPrintedPageNumbers = show;
    const labels = [
      ...(this.rootEl?.querySelectorAll<HTMLElement>(".lumen-editor-page-number, .lumen-detail-page-number") ?? []),
      ...(this.editor?.querySelectorAll<HTMLElement>(".lumen-editor-page-number") ?? []),
    ];
    for (const label of labels) {
      const id = label.dataset.annotationId;
      const prefix = label.dataset.pagePrefix;
      const annotation = id ? this.index.get(id) : undefined;
      if (!annotation || prefix === undefined) continue;
      label.textContent = this.annotationPageLabel(annotation, prefix);
      label.setAttribute("aria-label", `Edit ${this.annotationPageLabel(annotation, "page number ")}`);
    }
    // Preserve an inline edit if the user has it focused while changing the
    // setting. The list will be refreshed when that edit is committed/cancelled.
    if (!this.inspector?.querySelector(".lumen-page-number-input")) this.refreshInspector();
  }

  private syncDetachedTheme(surface: HTMLElement | null): void {
    if (!surface) return;
    surface.classList.remove("theme-light", "theme-sepia", "theme-dark");
    surface.classList.add(`theme-${this.theme}`);
    const appAccent = this.getAppAccentColor();
    if (appAccent) surface.style.setProperty("--lumen-accent", appAccent);
  }

  private detachedDocument(): Document {
    return this.mobileRuntime ? this.containerEl.ownerDocument : document;
  }

  private prepareDetachedSurface(surface: HTMLElement): void {
    this.syncDetachedTheme(surface);
    if (!this.mobileRuntime) return;
    surface.addClass("is-mobile-surface");
    this.updateDetachedMobileSurface(surface);
  }

  private updateDetachedMobileSurface(surface: HTMLElement): void {
    for (const property of [
      "--lumen-mobile-viewport-top",
      "--lumen-mobile-viewport-center",
      "--lumen-mobile-viewport-height",
      "--lumen-mobile-keyboard-offset",
      "--lumen-mobile-keyboard-extra-height",
    ]) {
      const value = this.rootEl?.style.getPropertyValue(property);
      if (value) surface.style.setProperty(property, value);
    }
    surface.classList.toggle("has-mobile-keyboard", this.rootEl?.classList.contains("has-mobile-keyboard") ?? false);
  }

  private startMobileKeyboardProbe(): void {
    if (!this.mobileRuntime) return;
    window.clearTimeout(this.mobileKeyboardProbeTimer);
    this.mobileKeyboardProbeCount = 0;
    const probe = () => {
      this.mobileKeyboardProbeTimer = 0;
      this.updateMobileViewportMetrics();
      if (++this.mobileKeyboardProbeCount >= 12) return;
      this.mobileKeyboardProbeTimer = window.setTimeout(probe, 60);
    };
    probe();
  }

  private scheduleMobileViewportUpdate(delay = 72): void {
    if (!this.mobileRuntime) return;
    window.clearTimeout(this.mobileResizeTimer);
    this.mobileResizeTimer = window.setTimeout(() => {
      this.mobileResizeTimer = 0;
      const width = this.rootEl?.clientWidth ?? 0;
      const layoutWidthChanged = this.mobileLayoutWidth > 0 && width > 0
        && Math.abs(width - this.mobileLayoutWidth) >= 48;
      if (width > 0) this.mobileLayoutWidth = width;
      this.updateMobileViewportMetrics();
      // Opening the software keyboard fires resize events in mobile WebViews.
      // Re-rendering a fitted PDF during that animation causes the document to
      // jump or temporarily disappear, so only refit after a real width change
      // such as rotation or split-view resizing.
      if (!layoutWidthChanged || !this.mobileFitMode || !this.pdfDocument) return;
      const fit = this.mobileFitZoom();
      if (Math.abs(fit - this.zoom) >= .01) void this.setZoom(fit, true);
    }, delay);
  }

  private updateMobileViewportMetrics(): void {
    if (!this.mobileRuntime || !this.rootEl?.isConnected) return;
    const doc = this.containerEl.ownerDocument;
    // Cache alongside the existing viewport reads, never during scrolling or
    // the toolbar animation. Safe-area insets can exceed the normal page anchor.
    const viewWindow = doc.defaultView;
    const scrollStyle = viewWindow?.getComputedStyle(this.scrollEl);
    this.mobileDocumentClearance = Number.parseFloat(scrollStyle?.scrollPaddingTop ?? "") || 0;
    this.mobileSafeArea = {
      left: Math.max(0, (Number.parseFloat(scrollStyle?.paddingLeft ?? "") || 0) - 8),
      right: Math.max(0, (Number.parseFloat(scrollStyle?.paddingRight ?? "") || 0) - 8),
      bottom: Math.max(0, (Number.parseFloat(scrollStyle?.paddingBottom ?? "") || 0) - 24),
    };
    const viewport = viewWindow?.visualViewport;
    const viewportWidth = viewport?.width ?? viewWindow?.innerWidth ?? this.rootEl.clientWidth;
    const reportedViewportHeight = viewport?.height ?? viewWindow?.innerHeight ?? this.rootEl.clientHeight;
    const viewportTop = viewport?.offsetTop ?? 0;
    if (!this.mobileViewportBaselineWidth
      || Math.abs(viewportWidth - this.mobileViewportBaselineWidth) >= 80) {
      this.mobileViewportBaselineWidth = viewportWidth;
      this.mobileViewportBaselineHeight = reportedViewportHeight;
      this.mobilePanelHeight = 0;
      this.rootEl.style.removeProperty("--lumen-mobile-panel-height");
    } else {
      this.mobileViewportBaselineHeight = Math.max(this.mobileViewportBaselineHeight, reportedViewportHeight);
    }
    const platformMetrics = Platform as typeof Platform & ObsidianMobilePlatformMetrics;
    const nativeKeyboardVisible = platformMetrics.mobileSoftKeyboardVisible === true;
    const nativeDeviceHeight = Number(platformMetrics.mobileDeviceHeight) || 0;
    const nativeKeyboardHeight = Number(platformMetrics.mobileKeyboardHeight) || 0;
    const viewportReduced = this.mobileViewportBaselineHeight - reportedViewportHeight >= 80;
    // An input can stay focused after Android dismisses the keyboard. Focus
    // alone must not keep the panel in its keyboard position.
    const keyboardOpen = nativeKeyboardVisible || viewportReduced;
    let viewportHeight = reportedViewportHeight;
    const nativeVisibleHeight = nativeDeviceHeight - nativeKeyboardHeight;
    const nativeMetricsUsable = nativeKeyboardVisible
      && nativeKeyboardHeight > 80
      && nativeVisibleHeight >= 180
      && nativeDeviceHeight <= Math.max(this.mobileViewportBaselineHeight, reportedViewportHeight) * 1.6;
    if (nativeMetricsUsable) viewportHeight = Math.min(viewportHeight, nativeVisibleHeight);
    else if (nativeKeyboardVisible && !viewportReduced) {
      // Older mobile shells expose only the keyboard-visible flag. Reserve a
      // conservative keyboard region instead of allowing fixed panels to sit
      // underneath an overlaying native keyboard.
      viewportHeight = Math.min(viewportHeight, Math.max(220, this.mobileViewportBaselineHeight * .56));
    }
    const rootRect = this.rootEl.getBoundingClientRect();
    if (!keyboardOpen && !this.mobilePanelHeight && this.searchPanel?.isConnected) {
      const measured = Number.parseFloat(getComputedStyle(this.searchPanel).height);
      if (measured > 0) {
        this.mobilePanelHeight = measured;
        this.rootEl.style.setProperty("--lumen-mobile-panel-height", `${Math.round(measured)}px`);
      }
    }
    const layoutHeight = Math.max(viewWindow?.innerHeight ?? 0, doc.documentElement.clientHeight, rootRect.bottom);
    const keyboardOffset = keyboardOpen ? Math.max(0, layoutHeight - viewportTop - viewportHeight) : 0;
    // Some Android WebViews resize the Obsidian leaf itself to the visible
    // keyboard viewport. Keep the reader surface full-height in that case so
    // the PDF does not expose the app's black body background beneath it.
    // When the host already remains full-height (overlay keyboards), this is
    // zero and the existing geometry is untouched.
    const previousKeyboardExtra = Number.parseFloat(
      this.rootEl.style.getPropertyValue("--lumen-mobile-keyboard-extra-height"),
    ) || 0;
    const hostCollapsedForKeyboard = keyboardOpen && (previousKeyboardExtra > 0 || (rootRect.height > 0
      && layoutHeight - rootRect.height >= 100));
    const keyboardExtraHeight = hostCollapsedForKeyboard ? keyboardOffset : 0;
    const viewportCenter = viewportTop + viewportHeight / 2;
    this.rootEl.classList.toggle("has-mobile-keyboard", keyboardOpen);
    this.rootEl.style.setProperty("--lumen-mobile-viewport-top", `${Math.round(viewportTop)}px`);
    this.rootEl.style.setProperty("--lumen-mobile-viewport-center", `${Math.round(viewportCenter)}px`);
    this.rootEl.style.setProperty("--lumen-mobile-viewport-height", `${Math.round(viewportHeight)}px`);
    this.rootEl.style.setProperty("--lumen-mobile-keyboard-offset", `${Math.round(keyboardOffset)}px`);
    this.rootEl.style.setProperty("--lumen-mobile-keyboard-extra-height", `${Math.round(keyboardExtraHeight)}px`);
    this.updateDetachedMobileSurface(this.selectionPalette ?? this.editor ?? this.rootEl);
    if (this.selectionPalette && this.editor) this.updateDetachedMobileSurface(this.editor);
    this.editor?.classList.toggle("has-mobile-keyboard", keyboardOpen);
    this.scheduleSelectionPalettePosition();
    window.requestAnimationFrame(() => this.ensureMobileFocusedControlVisible());
  }

  private ensureMobileFocusedControlVisible(): void {
    if (!this.mobileRuntime) return;
    const doc = this.containerEl.ownerDocument;
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const scroller = active.closest<HTMLElement>(".lumen-mark-editor.is-mobile-surface, .lumen-inspector-detail");
    if (!scroller) return;
    const controlRect = active.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const topLimit = scrollerRect.top + 12;
    const bottomLimit = scrollerRect.bottom - 12;
    if (controlRect.bottom > bottomLimit) scroller.scrollTop += controlRect.bottom - bottomLimit;
    else if (controlRect.top < topLimit) scroller.scrollTop -= topLimit - controlRect.top;
  }

  private mobileFitZoom(): number {
    if (!this.mobileRuntime || !this.baselineWidth) return 1.25;
    const scrollWidth = this.scrollEl?.clientWidth || this.rootEl?.clientWidth || this.contentEl.clientWidth || 320;
    const scrollStyle = this.scrollEl ? getComputedStyle(this.scrollEl) : null;
    const horizontalPadding = (Number.parseFloat(scrollStyle?.paddingLeft ?? "0") || 0)
      + (Number.parseFloat(scrollStyle?.paddingRight ?? "0") || 0);
    const availableWidth = Math.max(220, scrollWidth - horizontalPadding);
    return clamp(Math.floor((availableWidth / this.baselineWidth) * 20) / 20, this.minimumZoom(), 2);
  }

  private handleMobileVisibilityChange(): void {
    if (!this.mobileRuntime) return;
    const hidden = this.containerEl.ownerDocument.visibilityState === "hidden";
    if (hidden) {
      this.mobileSuspended = true;
      this.mobileZoom?.cancel();
      this.searchGeneration++;
      window.clearTimeout(this.selectionChangeTimer);
      this.selectionChangeTimer = 0;
      this.cancelMobileLongPress();
      for (const state of this.mountedPages) {
        this.cancelPageRender(state);
        this.cancelPendingTextLayer(state);
      }
      this.clearPageCanvasCache();
      if (this.bundle) void Promise.all([this.bundle.repository.flushJournal(), this.bundle.flushAnnotationColour()]).catch(error => {
        console.error("Lumen could not flush annotations while the mobile app was backgrounded", error);
      });
      return;
    }
    this.mobileSuspended = false;
    this.updateMobileViewportMetrics();
    this.pagePreviewReadyAt = 0;
    const detailDelay = this.postScrollDetailDelay();
    this.pageDetailReadyAt = performance.now() + detailDelay;
    window.clearTimeout(this.pageDetailTimer);
    this.pageDetailTimer = window.setTimeout(() => this.finishPageDetails(), detailDelay);
    for (const state of this.pages.values()) if (state.wanted) this.schedulePageMount(state);
    this.pumpPageMounts();
    if (this.searchPanel?.classList.contains("is-open") && this.searchInput.value.trim().length >= 2) {
      void this.runSearch(this.searchInput.value);
    }
  }

  private async writeClipboard(value: string): Promise<void> {
    if (!this.mobileRuntime) {
      await navigator.clipboard.writeText(value);
      return;
    }
    const doc = this.detachedDocument();
    const clipboard = doc.defaultView?.navigator.clipboard ?? navigator.clipboard;
    try {
      if (!clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await clipboard.writeText(value);
      return;
    } catch (clipboardError) {
      const input = doc.body.createEl("textarea", { attr: { "aria-hidden": "true" } });
      input.value = value;
      input.addClass("lumen-clipboard-proxy");
      input.select();
      input.setSelectionRange(0, input.value.length);
      // execCommand remains the only synchronous copy fallback in older
      // Capacitor WebViews when the modern Clipboard API is unavailable.
      const legacyCopy: unknown = Reflect.get(doc, "execCommand");
      const copied = typeof legacyCopy === "function" && Boolean(legacyCopy.call(doc, "copy"));
      input.remove();
      if (!copied) throw clipboardError;
    }
  }

  private getAppAccentColor(): string {
    // Reading a custom property returns its unresolved var() expression. Resolve
    // it on a neutral probe before PDF theme classes can replace its HSL inputs.
    const doc = this.mobileRuntime ? this.containerEl.ownerDocument : document;
    const probe = doc.body.createSpan({ cls: "lumen-accent-probe" });
    probe.setCssProps({ color: "var(--interactive-accent)" });
    const accent = this.mobileRuntime
      ? doc.defaultView?.getComputedStyle(probe).color ?? ""
      : getComputedStyle(probe).color;
    probe.remove();
    return accent;
  }

  private updateCurrentPage(): void {
    if (!this.pdfDocument) return;
    // Treat the upper portion of the viewport as the reader's page-change
    // boundary. A fixed 24px boundary made the outgoing page stay current
    // until it was almost completely gone; this responsive, bounded anchor
    // lets the incoming page take over once it reaches the main reading area.
    const viewportOffset = clamp(
      this.scrollEl.clientHeight * CURRENT_PAGE_VIEWPORT_FRACTION,
      CURRENT_PAGE_MIN_OFFSET,
      CURRENT_PAGE_MAX_OFFSET,
    );
    const target = this.scrollEl.scrollTop + Math.max(viewportOffset, this.mobileDocumentClearance)
      + (this.mobileRuntime ? MOBILE_PAGE_BOUNDARY_TOLERANCE : 0);
    let low = 1;
    let high = this.pdfDocument.numPages;
    let bestPage = 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const shell = this.pages.get(middle)?.shell;
      if (!shell) break;
      if (shell.offsetTop <= target) {
        bestPage = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    this.currentPage = bestPage;
    this.pageInput.value = String(bestPage);
    this.updateOutlineCurrent();
  }

  private handleScrollActivity(): void {
    const now = performance.now();
    const nextScrollTop = this.scrollEl.scrollTop;
    if (this.instantJumpPending && !this.isScrolling) {
      // An instant programmatic jump (restoring the reading position) is one
      // move rather than a gesture, so its destination renders straight away.
      this.instantJumpPending = false;
      this.lastScrollTop = nextScrollTop;
      this.lastScrollEventAt = now;
      return;
    }
    window.clearTimeout(this.pagePreviewTimer);
    this.pagePreviewTimer = 0;
    this.pagePreviewReadyAt = Number.POSITIVE_INFINITY;
    window.clearTimeout(this.pageDetailTimer);
    this.pageDetailTimer = 0;
    this.pageDetailReadyAt = Number.POSITIVE_INFINITY;
    const elapsed = now - this.lastScrollEventAt;
    const distance = Math.abs(nextScrollTop - this.lastScrollTop);
    if (!this.isScrolling) this.scrollVelocity = 0;
    const instantVelocity = distance * 1000 / clamp(elapsed, 16, 250);
    this.scrollVelocity += (instantVelocity - this.scrollVelocity) * (1 - Math.exp(-Math.max(1, elapsed) / SCROLL_VELOCITY_SMOOTHING_MS));
    this.lastScrollEventAt = now;
    if (nextScrollTop !== this.lastScrollTop) this.scrollDirection = nextScrollTop > this.lastScrollTop ? 1 : -1;
    this.lastScrollTop = nextScrollTop;
    const renderBudget = this.mobileRuntime ? MOBILE_SCROLL_RENDER_BUDGET : SCROLL_RENDER_BUDGET;
    // A preview is never costlier than full detail, so the detail estimate
    // also bounds it before many previews have been timed.
    const previewSeconds = Math.min(this.previewRenderMs, this.detailRenderMs) / 1000;
    const wasFast = this.fastScrolling;
    // A single huge jump (scrollbar drag, programmatic move) spikes the
    // instantaneous rate and waits for the landing instead of rendering pages
    // it passes over.
    this.fastScrolling = this.scrollPageRate() * previewSeconds > renderBudget
      || this.scrollPageRate(instantVelocity) * previewSeconds > renderBudget * 2;
    if (!this.isScrolling) {
      this.isScrolling = true;
      for (const state of this.mountedPages) {
        this.cancelPendingTextLayer(state);
        // A first paint already under way is still worth finishing at reading
        // pace; detail upgrades wait until scrolling stops.
        if (state.rendering && (this.fastScrolling || (state.canvasReady && !this.detailAffordableWhileScrolling()))) {
          this.cancelPageRender(state);
        }
      }
      if (!this.fastScrolling) this.queueScrollPreviews();
    } else if (this.fastScrolling && !wasFast) {
      for (const state of this.mountedPages) if (state.rendering) this.cancelPageRender(state);
    } else if (!this.fastScrolling && wasFast) {
      this.queueScrollPreviews();
    }
    window.clearTimeout(this.scrollIdleTimer);
    this.scrollIdleTimer = window.setTimeout(() => this.finishScrollActivity(), SCROLL_IDLE_DELAY_MS);
  }

  private queueScrollPreviews(): void {
    for (const state of this.wantedPages) {
      if (!state.rendering && this.pageNeedsCanvasWork(state)) this.schedulePageMount(state);
    }
  }

  private recordRenderCost(detail: boolean, elapsed: number): void {
    if (!Number.isFinite(elapsed) || elapsed <= 0) return;
    if (detail) this.detailRenderMs += (elapsed - this.detailRenderMs) * RENDER_COST_SMOOTHING;
    else this.previewRenderMs += (elapsed - this.previewRenderMs) * RENDER_COST_SMOOTHING;
  }

  /** Pages per second currently passing through the viewport. */
  private scrollPageRate(velocity = this.scrollVelocity): number {
    return velocity / Math.max(1, this.baselineHeight * this.zoom + PAGE_GAP_PX);
  }

  private detailAffordableWhileScrolling(): boolean {
    const budget = this.mobileRuntime ? MOBILE_SCROLL_DETAIL_BUDGET : SCROLL_DETAIL_BUDGET;
    return this.scrollPageRate() * this.detailRenderMs / 1000 <= budget;
  }

  private postScrollDetailDelay(): number {
    return this.detailRenderMs <= CHEAP_DETAIL_RENDER_MS ? 0 : PAGE_DETAIL_DELAY_MS;
  }

  private finishScrollActivity(): void {
    this.scrollIdleTimer = 0;
    this.isScrolling = false;
    this.fastScrolling = false;
    this.scrollVelocity = 0;
    const detailDelay = this.postScrollDetailDelay();
    this.pagePreviewReadyAt = 0;
    this.pageDetailReadyAt = performance.now() + detailDelay;
    this.updateCurrentPage();
    if (detailDelay) {
      this.finishPagePreviews();
      this.pageDetailTimer = window.setTimeout(() => this.finishPageDetails(), detailDelay);
    } else {
      this.finishPageDetails();
    }
  }

  private finishPagePreviews(): void {
    this.pagePreviewTimer = 0;
    if (this.isScrolling) return;
    this.pagePreviewReadyAt = 0;
    const wanted = Array.from(this.pages.values())
      .filter(state => state.wanted)
      .sort((left, right) => Math.abs(left.pageNumber - this.currentPage) - Math.abs(right.pageNumber - this.currentPage));
    for (const state of wanted) this.schedulePageMount(state);
    this.pumpPageMounts();
  }

  private finishPageDetails(): void {
    this.pageDetailTimer = 0;
    if (this.isScrolling) return;
    this.pageDetailReadyAt = 0;
    const wanted = Array.from(this.pages.values())
      .filter(state => state.wanted)
      .sort((left, right) => Math.abs(left.pageNumber - this.currentPage) - Math.abs(right.pageNumber - this.currentPage));
    for (const state of wanted) {
      this.schedulePageMount(state);
      this.scheduleTextLayer(state);
    }
    this.pumpPageMounts();
  }

  private goToPage(page: number, behavior: ScrollBehavior = "smooth", yRatio?: number): void {
    if (!this.pdfDocument) return;
    const target = clamp(Math.round(page), 1, this.pdfDocument.numPages);
    const shell = this.pages.get(target)?.shell;
    if (!shell) return;
    this.currentPage = target;
    this.pageInput.value = String(target);
    this.updateOutlineCurrent();
    const rootRect = this.scrollEl.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    const clearance = this.mobileRuntime
      ? Math.max(14, this.mobileDocumentClearance)
      : 14;
    const offset = yRatio === undefined
      ? clearance
      : Math.max(clearance, Math.min(160, this.scrollEl.clientHeight * .2)) - clamp(yRatio, 0, 1) * shellRect.height;
    const targetTop = this.scrollEl.scrollTop + shellRect.top - rootRect.top - offset;
    if (behavior === "instant" && !this.isScrolling) {
      this.instantJumpPending = true;
      // The jump's scroll event runs before the next frame's callbacks. If the
      // position did not change there is no event, so never let the flag
      // swallow a later user scroll.
      window.requestAnimationFrame(() => { this.instantJumpPending = false; });
    }
    this.scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior });
  }

  private captureSelection(): void {
    if (!this.bundle || this.desktopZoomPreview !== null) return;
    const nativeSelection = this.containerEl.ownerDocument.defaultView?.getSelection() ?? null;
    if (!nativeSelection || nativeSelection.isCollapsed || !nativeSelection.rangeCount) return;
    const range = nativeSelection.getRangeAt(0).cloneRange();
    if (this.mobileRuntime && !this.selectionRangeBelongsToReader(range)) return;
    const rawQuote = normalizeQuoteText(range.toString());
    if (!rawQuote) return;
    // PDF.js can represent punctuation and narrow glyphs as sub-pixel or even
    // zero-width boundary rectangles. Discarding those anchors made the saved
    // quote include characters that the visible mark did not. Keep finite line
    // anchors here; coalescing below absorbs adjacent anchors and removes any
    // standalone zero-width caret/newline rectangles.
    const rects = Array.from(range.getClientRects()).filter(rect => Number.isFinite(rect.left)
      && Number.isFinite(rect.top)
      && Number.isFinite(rect.width)
      && Number.isFinite(rect.height)
      && rect.width >= 0
      && rect.height > 0);
    if (!rects.length) return;
    const byPage = new Map<number, NormalizedRect[]>();
    const quoteRanges = new Map<number, AnnotationQuoteRange[]>();
    const quoteRangeVersions = new Map<number, QuoteRangeVersion>();
    const [firstPage, lastPage] = this.pageRangeForClientRects(rects);
    for (let pageNumber = firstPage; pageNumber <= lastPage; pageNumber++) {
      const state = this.pages.get(pageNumber);
      if (!state?.stage) continue;
      const pageRect = state.stage.getBoundingClientRect();
      const normalized: NormalizedRect[] = [];
      for (const rect of rects) {
        const left = Math.max(rect.left, pageRect.left);
        const right = Math.min(rect.right, pageRect.right);
        const top = Math.max(rect.top, pageRect.top);
        const bottom = Math.min(rect.bottom, pageRect.bottom);
        if (right < left || bottom <= top) continue;
        normalized.push({
          x: (left - pageRect.left) / pageRect.width,
          y: (top - pageRect.top) / pageRect.height,
          width: (right - left) / pageRect.width,
          height: (bottom - top) / pageRect.height,
        });
      }
      const coalesced = this.coalesceSelectionRects(normalized);
      if (coalesced.length) {
        byPage.set(state.pageNumber, coalesced);
        const ranges = this.selectedQuoteRanges(state, range);
        if (ranges.length) {
          quoteRanges.set(state.pageNumber, ranges);
          quoteRangeVersions.set(state.pageNumber, state.quoteRangeVersion ?? 1);
        }
      }
    }
    if (!byPage.size) return;
    const quote = quoteRanges.size === byPage.size ? quoteFromPageRanges(quoteRanges) : rawQuote;
    if (!quote) return;
    const paletteBounds = Array.from(byPage, ([page, fragments]) => {
      const bounds = { page, left: 1, top: 1, right: 0, bottom: 0 };
      for (const rect of fragments) {
        bounds.left = Math.min(bounds.left, rect.x);
        bounds.top = Math.min(bounds.top, rect.y);
        bounds.right = Math.max(bounds.right, rect.x + rect.width);
        bounds.bottom = Math.max(bounds.bottom, rect.y + rect.height);
      }
      return bounds;
    });
    this.selection = { quote, pages: byPage, quoteRanges, quoteRangeVersions, nativeRange: range, paletteBounds };
    if (this.extensionGroupId) this.showExtensionPalette();
    else this.showSelectionPalette();
  }

  private selectedQuoteRanges(state: PageState, selection: Range): AnnotationQuoteRange[] {
    const runs = state.quoteTextRuns ?? [];
    const slices: QuoteRunSlice[] = [];
    const doc = state.shell.ownerDocument;
    for (let index = 0; index < runs.length; index++) {
      const run = runs[index];
      if (!run.text || !selection.intersectsNode(run.element)) continue;
      const clipped = doc.createRange();
      clipped.selectNodeContents(run.element);
      if (selection.compareBoundaryPoints(Range.START_TO_START, clipped) > 0) {
        clipped.setStart(selection.startContainer, selection.startOffset);
      }
      if (selection.compareBoundaryPoints(Range.END_TO_END, clipped) < 0) {
        clipped.setEnd(selection.endContainer, selection.endOffset);
      }
      const prefix = doc.createRange();
      prefix.selectNodeContents(run.element);
      prefix.setEnd(clipped.startContainer, clipped.startOffset);
      const start = prefix.toString().length;
      slices.push({ index, start, end: start + clipped.toString().length });
    }
    return quoteRangesForSlices(runs, slices);
  }

  private selectionRangeBelongsToReader(range: Range): boolean {
    const start = range.startContainer.instanceOf(Element) ? range.startContainer : range.startContainer.parentElement;
    const end = range.endContainer.instanceOf(Element) ? range.endContainer : range.endContainer.parentElement;
    return Boolean(start && end
      && this.pagesEl.contains(start)
      && this.pagesEl.contains(end)
      && start.closest(".lumen-text-layer")
      && end.closest(".lumen-text-layer"));
  }

  private scheduleMobileSelectionCapture(delay = 170): void {
    if (Date.now() < this.mobilePinchSuppressUntil) return;
    if (!this.mobileRuntime || !this.rootEl?.isConnected) return;
    window.clearTimeout(this.selectionChangeTimer);
    this.selectionChangeTimer = window.setTimeout(() => {
      this.selectionChangeTimer = 0;
      if (this.suppressNextSelectionCapture) {
        this.suppressNextSelectionCapture = false;
        return;
      }
      const selection = this.containerEl.ownerDocument.defaultView?.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) {
        // Tapping a palette control can collapse the native text selection on
        // iOS. Keep the already captured geometry until the user applies a
        // style or taps outside the palette.
        if (!this.selectionPalette) this.selection = null;
        return;
      }
      const range = selection.getRangeAt(0);
      const captured = this.selection?.nativeRange;
      if (this.selectionPalette && captured
        && range.startContainer === captured.startContainer && range.startOffset === captured.startOffset
        && range.endContainer === captured.endContainer && range.endOffset === captured.endOffset) return;
      this.captureSelection();
    }, delay);
  }

  private coalesceSelectionRects(rects: NormalizedRect[]): NormalizedRect[] {
    const ordered = rects.slice().sort((left, right) => left.y - right.y || left.x - right.x);
    const merged: NormalizedRect[] = [];
    for (const rect of ordered) {
      let match = -1;
      for (let index = merged.length - 1; index >= 0; index--) {
        const candidate = merged[index];
        // Rects are y-sorted, so once the newest candidate is entirely above
        // this line no earlier entry can match. This keeps long selections
        // effectively linear instead of comparing every pair of fragments.
        if (candidate.y + candidate.height < rect.y) break;
        const overlap = Math.min(candidate.y + candidate.height, rect.y + rect.height) - Math.max(candidate.y, rect.y);
        const sharedHeight = overlap / Math.max(.000001, Math.min(candidate.height, rect.height));
        const horizontalDistance = Math.max(0,
          Math.max(rect.x - (candidate.x + candidate.width), candidate.x - (rect.x + rect.width)));
        const joinDistance = Math.max(.0015, Math.min(candidate.height, rect.height) * .45);
        if (sharedHeight >= .72 && horizontalDistance <= joinDistance) {
          match = index;
          break;
        }
      }
      if (match >= 0) {
        const previous = merged[match];
        const right = Math.max(previous.x + previous.width, rect.x + rect.width);
        const bottom = Math.max(previous.y + previous.height, rect.y + rect.height);
        previous.x = Math.min(previous.x, rect.x);
        previous.y = Math.min(previous.y, rect.y);
        previous.width = right - previous.x;
        previous.height = bottom - previous.y;
      } else {
        merged.push({ ...rect });
      }
    }
    return merged.filter(rect => rect.width > 0 && rect.height > 0);
  }

  private pageRangeForClientRects(rects: DOMRect[]): [number, number] {
    if (!this.pdfDocument) return [1, 0];
    const root = this.scrollEl.getBoundingClientRect();
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const rect of rects) {
      top = Math.min(top, rect.top);
      bottom = Math.max(bottom, rect.bottom);
    }
    const minY = this.scrollEl.scrollTop + top - root.top;
    const maxY = this.scrollEl.scrollTop + bottom - root.top;
    let low = 1;
    let high = this.pdfDocument.numPages;
    let first = high;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const shell = this.pages.get(middle)?.shell;
      if (!shell) break;
      if (shell.offsetTop + shell.offsetHeight >= minY) {
        first = middle;
        high = middle - 1;
      } else low = middle + 1;
    }
    low = first;
    high = this.pdfDocument.numPages;
    let last = first;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const shell = this.pages.get(middle)?.shell;
      if (!shell) break;
      if (shell.offsetTop <= maxY) {
        last = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    return [first, last];
  }

  private showSelectionPalette(): void {
    if (!this.selection) return;
    const pendingSelection = this.selection;
    this.stopSelectionPalettePosition();
    this.selectionPalette?.remove();
    this.selectionPalette = null;
    const palette = this.containerEl.ownerDocument.body.createDiv({ cls: "lumen-selection-palette" });
    this.prepareDetachedSurface(palette);
    if (this.mobileRuntime) {
      palette.setAttribute("role", "toolbar");
      palette.setAttribute("aria-label", "PDF annotation tools");
    }
    this.selectionPalette = palette;
    const bundle = this.bundle;
    const chooseColour = (colour: AnnotationColour) => this.rememberAnnotationColour(colour);
    let displayColour: (colour: AnnotationColour) => void;
    if (this.mobileRuntime) {
      palette.addClass("lumen-mobile-annotation-palette");
      // Avoid focusing a button on tap so iOS can keep the native selection.
      // The picker still handles touch scrolling and keyboard focus normally.
      palette.addEventListener("mousedown", event => event.preventDefault());
      displayColour = mobileSelectionColours(palette, chooseColour, () => this.scheduleSelectionPalettePosition());
      palette.createDiv({ cls: "lumen-palette-divider", attr: { "aria-hidden": "true" } });
    } else {
      const colors = palette.createDiv({ cls: "lumen-color-row" });
      const chips = MARK_COLORS.map(colour => {
        const chip = colors.createEl("button", { cls: "lumen-color-chip", attr: { "aria-label": `Choose ${colour}` } });
        chip.dataset.color = colour;
        chip.style.setProperty("--mark-color", colour);
        chip.addEventListener("click", event => {
          event.stopPropagation();
          chooseColour(colour);
        });
        return chip;
      });
      displayColour = colour => {
        for (const chip of chips) {
          const active = chip.dataset.color === colour;
          chip.classList.toggle("is-active", active);
          chip.setAttribute("aria-pressed", String(active));
        }
      };
    }
    let displayedColour = resolveAnnotationColour(bundle?.annotationColour, this.vaultAnnotationColour);
    const refreshColour = () => {
      displayedColour = resolveAnnotationColour(bundle?.annotationColour, this.vaultAnnotationColour);
      displayColour(displayedColour);
    };
    refreshColour();
    const unsubscribePdf = bundle?.annotationColour.subscribe(refreshColour);
    const unsubscribeVault = this.vaultAnnotationColour?.subscribe(refreshColour);
    this.selectionPaletteColourCleanup = () => {
      unsubscribePdf?.();
      unsubscribeVault?.();
    };
    const styles = palette.createDiv({ cls: "lumen-style-row lumen-selection-styles" });
    for (const [style, icon] of [["highlight", "highlighter"], ["underline", "underline"], ["dashed", "minus"], ["dotted", "ellipsis"], ["strike", "strikethrough"], ["box", "square"], ["comment", "message-square"]] as const) {
      styles.append(iconButton(icon, `Apply ${markLabel(style)}`, () => {
        this.commitSelection(style, displayedColour, style === "comment");
      }));
    }
    if (this.mobileRuntime) palette.createDiv({ cls: "lumen-palette-divider", attr: { "aria-hidden": "true" } });
    const actions = palette.createDiv({ cls: "lumen-palette-actions" });
    actions.append(iconButton("copy", "Copy selected text", () => {
      void this.writeClipboard(pendingSelection.quote);
      this.closeSelectionPalette();
    }));
    this.trackSelectionPalettePosition();
  }

  private showExtensionPalette(): void {
    if (!this.selection || !this.extensionGroupId) return;
    const pendingSelection = this.selection;
    this.stopSelectionPalettePosition();
    this.selectionPalette?.remove();
    const palette = this.containerEl.ownerDocument.body.createDiv({ cls: "lumen-selection-palette lumen-extension-palette" });
    this.prepareDetachedSurface(palette);
    if (this.mobileRuntime) {
      palette.setAttribute("role", "dialog");
      palette.setAttribute("aria-label", "Extend annotation");
    }
    this.selectionPalette = palette;
    const controls = palette.createDiv({ cls: "lumen-extension-controls" });
    controls.createSpan({ cls: "lumen-extension-label", text: "Extend annotation" });
    const actions = controls.createDiv({ cls: "lumen-palette-actions" });
    actions.append(iconButton("check", "Apply extension", () => this.commitExtension()));
    actions.append(iconButton("x", "Cancel extension", () => this.cancelExtension()));
    palette.createDiv({
      cls: "lumen-extension-preview",
      text: pendingSelection.quote,
      attr: { "aria-label": "Selected text preview", role: "status" },
    });
    if (this.mobileRuntime) return;
    this.trackSelectionPalettePosition();
  }

  private trackSelectionPalettePosition(): void {
    const palette = this.selectionPalette;
    const doc = this.containerEl.ownerDocument;
    const viewWindow = doc.defaultView;
    if (!palette || !viewWindow) return;
    if (!this.mobileRuntime) palette.classList.add("is-desktop-surface");
    const update = () => this.scheduleSelectionPalettePosition();
    // Capture scroll from ancestors too: a popout or enclosing workspace can
    // move this pane without changing its own scroll offset.
    doc.addEventListener("scroll", update, { capture: true, passive: true });
    viewWindow.addEventListener("resize", update, { passive: true });
    doc.addEventListener("selectionchange", update);
    viewWindow.visualViewport?.addEventListener("resize", update, { passive: true });
    viewWindow.visualViewport?.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(this.scrollEl);
    observer.observe(palette);
    if (this.mobileRuntime) observer.observe(this.toolbarEl);
    this.selectionPaletteCleanup = () => {
      doc.removeEventListener("scroll", update, true);
      viewWindow.removeEventListener("resize", update);
      doc.removeEventListener("selectionchange", update);
      viewWindow.visualViewport?.removeEventListener("resize", update);
      viewWindow.visualViewport?.removeEventListener("scroll", update);
      observer.disconnect();
      viewWindow.cancelAnimationFrame(this.selectionPaletteRaf);
      this.selectionPaletteRaf = 0;
    };
    this.positionSelectionPalette();
  }

  private stopSelectionPalettePosition(): void {
    this.selectionPaletteCleanup?.();
    this.selectionPaletteCleanup = null;
    this.selectionPaletteColourCleanup?.();
    this.selectionPaletteColourCleanup = null;
  }

  private scheduleSelectionPalettePosition(): void {
    if (!this.selectionPalette || !this.selectionPaletteCleanup || this.selectionPaletteRaf) return;
    const viewWindow = this.containerEl.ownerDocument.defaultView;
    if (!viewWindow) return;
    this.selectionPaletteRaf = viewWindow.requestAnimationFrame(() => {
      this.selectionPaletteRaf = 0;
      const nativeSelection = this.mobileRuntime ? null : viewWindow.getSelection();
      const captured = this.selection?.nativeRange;
      if (nativeSelection && !nativeSelection.isCollapsed && nativeSelection.rangeCount && captured) {
        const range = nativeSelection.getRangeAt(0);
        if (this.pagesEl.contains(range.startContainer) && this.pagesEl.contains(range.endContainer)
          && (range.startContainer !== captured.startContainer || range.startOffset !== captured.startOffset
            || range.endContainer !== captured.endContainer || range.endOffset !== captured.endOffset)) {
          this.captureSelection();
          return;
        }
      }
      this.positionSelectionPalette();
    });
  }

  private positionSelectionPalette(): void {
    const palette = this.selectionPalette;
    const selectedPages = this.selection?.paletteBounds;
    const viewWindow = this.containerEl.ownerDocument.defaultView;
    if (!palette || !selectedPages?.length || !viewWindow) return;
    const viewport = viewWindow.visualViewport;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportTop = viewport?.offsetTop ?? 0;
    const scroll = this.scrollEl.getBoundingClientRect();
    const root = this.rootEl.getBoundingClientRect();
    const toolbar = this.toolbarEl.getBoundingClientRect();
    const viewportWidth = viewport?.width ?? viewWindow.innerWidth;
    const viewportHeight = viewport?.height ?? viewWindow.innerHeight;
    const mobileHeight = this.mobileRuntime
      ? Number.parseFloat(this.rootEl.style.getPropertyValue("--lumen-mobile-viewport-height")) : 0;
    const viewportBottom = viewportTop + (this.mobileRuntime && mobileHeight > 0 ? Math.min(viewportHeight, mobileHeight) : viewportHeight);
    const bounds: PaletteRect = {
      left: Math.max(viewportLeft + this.mobileSafeArea.left, scroll.left, root.left),
      right: Math.min(viewportLeft + viewportWidth - this.mobileSafeArea.right, scroll.left + this.scrollEl.clientWidth, root.right),
      top: Math.max(viewportTop, scroll.top, root.top, toolbar.bottom),
      bottom: Math.min(viewportBottom - this.mobileSafeArea.bottom, scroll.top + this.scrollEl.clientHeight, root.bottom),
    };
    if (this.mobileRuntime) {
      const visible = bounds.right > bounds.left && bounds.bottom - bounds.top >= 38;
      palette.style.visibility = visible ? "" : "hidden";
      if (!visible) return;
    }
    // Desktop keeps controls reachable while a pane is fully offscreen.
    if (bounds.right <= bounds.left) {
      bounds.left = viewportLeft;
      bounds.right = viewportLeft + (viewport?.width ?? viewWindow.innerWidth);
    }
    if (bounds.bottom <= bounds.top) {
      bounds.top = viewportTop;
      bounds.bottom = viewportTop + (viewport?.height ?? viewWindow.innerHeight);
    }
    const width = bounds.right - bounds.left;
    const horizontalMargin = Math.min(SELECTION_PALETTE_MARGIN,
      this.mobileRuntime ? Math.max(0, (width - 276) / 2) : width / 4);
    const height = bounds.bottom - bounds.top;
    const verticalMargin = Math.min(SELECTION_PALETTE_MARGIN,
      this.mobileRuntime ? Math.max(0, (height - 38) / 2) : height / 4);
    bounds.left += horizontalMargin;
    bounds.right -= horizontalMargin;
    bounds.top += verticalMargin;
    bounds.bottom -= verticalMargin;
    const pageBounds = visibleSelectionPages(selectedPages,
      this.scrollEl.scrollTop + bounds.top - scroll.top,
      this.scrollEl.scrollTop + bounds.bottom - scroll.top,
      (page, edge) => {
        const shell = this.pages.get(page.page)?.shell;
        return shell ? shell.offsetTop + page[edge] * shell.offsetHeight : 0;
      });
    if (!pageBounds) return;
    let anchor: PaletteRect | null = null;
    for (const page of new Set(pageBounds)) {
      const stage = this.pages.get(page.page)?.shell.getBoundingClientRect();
      if (!stage) continue;
      const rect = {
        left: stage.left + page.left * stage.width,
        right: stage.left + page.right * stage.width,
        top: stage.top + page.top * stage.height,
        bottom: stage.top + page.bottom * stage.height,
      };
      anchor = anchor ? {
        left: Math.min(anchor.left, rect.left), right: Math.max(anchor.right, rect.right),
        top: Math.min(anchor.top, rect.top), bottom: Math.max(anchor.bottom, rect.bottom),
      } : rect;
    }
    if (!anchor) return;
    const maxWidth = `${Math.min(bounds.right - bounds.left, palette.classList.contains("lumen-extension-palette") ? 340 : Infinity)}px`;
    const maxHeight = `${bounds.bottom - bounds.top}px`;
    if (palette.style.maxWidth !== maxWidth) palette.style.maxWidth = maxWidth;
    if (!this.mobileRuntime && palette.style.maxHeight !== maxHeight) palette.style.maxHeight = maxHeight;
    const size = palette.getBoundingClientRect();
    const position = selectionPalettePosition(anchor, bounds, size.width, size.height);
    palette.style.left = `${position.left}px`;
    palette.style.top = `${position.top}px`;
    palette.dataset.placement = position.placement;
    if (!this.mobileRuntime) return;
    const picker = palette.querySelector<HTMLElement>(".lumen-mobile-colour-picker:not([hidden])");
    const swatch = palette.querySelector<HTMLElement>(".lumen-mobile-colour-trigger");
    if (!picker || !swatch) return;
    const row = palette.getBoundingClientRect();
    const swatchRect = swatch.getBoundingClientRect();
    const pickerPosition = mobileColourPickerPosition(row, (swatchRect.left + swatchRect.right) / 2, bounds, position.placement);
    picker.style.left = `${pickerPosition.left - row.left - palette.clientLeft}px`;
    picker.style.top = `${pickerPosition.top - row.top - palette.clientTop}px`;
    picker.style.maxHeight = `${pickerPosition.height}px`;
    picker.style.visibility = pickerPosition.height > 12 ? "" : "hidden";
    picker.dataset.placement = pickerPosition.placement;
  }

  private commitExtension(): void {
    if (!this.selection || !this.extensionGroupId || !this.bundle) return;
    const members = this.index.inGroup(this.extensionGroupId);
    if (!members.length) {
      this.cancelExtension();
      new Notice("The annotation to extend could not be found.");
      return;
    }
    const selection = this.selection;
    const groupId = this.extensionGroupId;
    const template = this.index.get(groupId) ?? members[0];
    const now = Date.now();
    // Marks saved without text anchors (older versions, or one extended by
    // the geometry fallback) regain them from their own rectangles when the
    // recovered text is exactly the saved quote, so they extend in page-text
    // order too. Otherwise the existing geometry fallback is used unchanged.
    const anchoredMembers = this.anchorMembersFromGeometry(members, template.quote) ?? members;
    const merged = extendAnnotationQuote(anchoredMembers, template.quote, selection.quote, selection.pages, selection.quoteRanges, selection.quoteRangeVersions);
    const byPage = new Map<number, PdfAnnotation>();
    for (const member of members) if (!byPage.has(member.page)) byPage.set(member.page, member);
    const updated = new Map<string, PdfAnnotation>();
    for (const member of members) {
      updated.set(member.id, { ...member, groupId, quote: merged.quote,
        ...quoteAnchorFields(merged.rangesByPage?.get(member.page), merged.versionsByPage?.get(member.page)), updatedAt: now });
    }
    for (const [page, rects] of selection.pages) {
      const existing = byPage.get(page);
      if (existing) {
        updated.set(existing.id, {
          ...existing,
          groupId,
          quote: merged.quote,
          ...quoteAnchorFields(merged.rangesByPage?.get(page), merged.versionsByPage?.get(page)),
          rects: this.mergeAnnotationRects(existing.rects, rects),
          updatedAt: now,
        });
      } else {
        const continuation = newAnnotation(page, this.mergeAnnotationRects([], rects), merged.quote, template.color, template.style);
        continuation.groupId = groupId;
        Object.assign(continuation, quoteAnchorFields(merged.rangesByPage?.get(page), merged.versionsByPage?.get(page)));
        continuation.note = template.note;
        continuation.tags = template.tags.slice();
        updated.set(continuation.id, continuation);
      }
    }
    const pages = new Set<number>();
    for (const annotation of updated.values()) {
      this.index.put(annotation);
      this.bundle.repository.queue({ op: "put", annotation });
      pages.add(annotation.page);
    }
    this.closeSelectionPalette();
    this.finishExtension();
    for (const page of pages) this.renderMarks(page);
    this.refreshInspector();
    new Notice(`Annotation extended across ${pages.size} page${pages.size === 1 ? "" : "s"}.`);
  }

  private anchorMembersFromGeometry(members: readonly PdfAnnotation[], quote: string): PdfAnnotation[] | null {
    if (members.every(member => normalizeQuoteRanges(member.quoteRangeVersion === 2 ? member.repairedQuoteRanges : member.quoteRanges))) return null;
    const rectsByPage = new Map<number, NormalizedRect[]>();
    for (const member of members) rectsByPage.set(member.page, [...rectsByPage.get(member.page) ?? [], ...member.rects]);
    const rangesByPage = new Map<number, AnnotationQuoteRange[]>();
    const versions = new Map<number, QuoteRangeVersion>();
    for (const [page, rects] of rectsByPage) {
      const state = this.pages.get(page);
      const ranges = state ? this.quoteRangesForGeometry(state, rects) : null;
      if (!state || !ranges?.length) return null;
      rangesByPage.set(page, ranges);
      versions.set(page, state.quoteRangeVersion ?? 1);
    }
    const expected = normalizeQuoteText(quote);
    if (!expected || quoteFromPageRanges(rangesByPage) !== expected) return null;
    return members.map(member => ({ ...member, ...quoteAnchorFields(rangesByPage.get(member.page), versions.get(member.page)) }));
  }

  /** Text-layer characters whose centres fall inside a saved mark, as page-text ranges. */
  private quoteRangesForGeometry(state: PageState, rects: readonly NormalizedRect[]): AnnotationQuoteRange[] | null {
    const runs = state.quoteTextRuns;
    const stage = state.stage;
    if (!state.textReady || !runs?.length || !stage || !rects.length) return null;
    const stageRect = stage.getBoundingClientRect();
    if (!(stageRect.width > 0) || !(stageRect.height > 0)) return null;
    const normalized = (rect: DOMRect) => ({
      left: (rect.left - stageRect.left) / stageRect.width,
      right: (rect.right - stageRect.left) / stageRect.width,
      top: (rect.top - stageRect.top) / stageRect.height,
      bottom: (rect.bottom - stageRect.top) / stageRect.height,
    });
    const doc = stage.ownerDocument;
    const range = doc.createRange();
    const slices: QuoteRunSlice[] = [];
    for (let index = 0; index < runs.length; index++) {
      const run = runs[index];
      if (!run.text) continue;
      const box = normalized(run.element.getBoundingClientRect());
      if (!rects.some(mark => box.left < mark.x + mark.width && box.right > mark.x && box.top < mark.y + mark.height && box.bottom > mark.y)) continue;
      // true/false for glyphs; null for whitespace, resolved by its neighbours.
      const members: Array<boolean | null> = [];
      for (const slice of textNodeSlices(run.element, 0, run.text.length)) {
        for (let offset = slice.start; offset < slice.end; offset++) {
          if (/\s/.test(slice.node.data[offset])) {
            members.push(null);
            continue;
          }
          range.setStart(slice.node, offset);
          range.setEnd(slice.node, offset + 1);
          const glyph = normalized(range.getBoundingClientRect());
          const x = (glyph.left + glyph.right) / 2;
          const y = (glyph.top + glyph.bottom) / 2;
          members.push(glyph.right > glyph.left && rects.some(mark => x >= mark.x && x <= mark.x + mark.width && y >= mark.y && y <= mark.y + mark.height));
        }
      }
      if (members.length !== run.text.length) return null;
      let start = -1;
      for (let offset = 0; offset <= members.length; offset++) {
        let inside = offset < members.length ? members[offset] : false;
        if (inside === null) {
          let next = offset + 1;
          while (next < members.length && members[next] === null) next++;
          inside = start >= 0 && next < members.length && members[next] === true;
        }
        if (inside && start < 0) start = offset;
        else if (!inside && start >= 0) {
          slices.push({ index, start, end: offset });
          start = -1;
        }
      }
    }
    return slices.length ? quoteRangesForSlices(runs, slices) : null;
  }

  private mergeAnnotationRects(existing: NormalizedRect[], added: NormalizedRect[]): NormalizedRect[] {
    const merged = existing.slice();
    for (const rect of added) {
      const duplicate = merged.some(item => Math.abs(item.x - rect.x) < .0005
        && Math.abs(item.y - rect.y) < .0005
        && Math.abs(item.width - rect.width) < .0005
        && Math.abs(item.height - rect.height) < .0005);
      if (!duplicate) merged.push(rect);
    }
    return merged;
  }

  private cancelExtension(): void {
    this.closeSelectionPalette();
    this.finishExtension();
  }

  private finishExtension(): void {
    this.extensionGroupId = null;
    this.rootEl?.classList.remove("is-extending-annotation");
  }

  private rememberAnnotationColour(colour: AnnotationColour): void {
    void this.bundle?.rememberAnnotationColour(colour).catch(error => {
      console.error("Lumen could not save the PDF annotation colour", error);
      new Notice("Lumen could not save this PDF’s annotation colour.");
    });
  }

  private commitSelection(style: MarkStyle, color: AnnotationColour, openEditor: boolean): void {
    if (!this.selection || !this.bundle) return;
    const annotations: PdfAnnotation[] = [];
    const hasCompleteRanges = this.selection.quoteRanges.size === this.selection.pages.size;
    for (const [page, rects] of this.selection.pages) {
      const annotation = newAnnotation(page, rects, this.selection.quote, color, style);
      if (hasCompleteRanges) {
        Object.assign(annotation, quoteAnchorFields(this.selection.quoteRanges.get(page), this.selection.quoteRangeVersions.get(page)));
      }
      annotations.push(annotation);
    }
    const first = annotations[0];
    if (first) this.rememberAnnotationColour(color);
    for (const annotation of annotations) {
      if (annotations.length > 1) annotation.groupId = first.id;
      this.index.put(annotation);
      this.bundle.repository.queue({ op: "put", annotation });
      this.renderMarks(annotation.page);
    }
    if (this.mobileRuntime) this.containerEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
    else window.getSelection()?.removeAllRanges();
    this.closeSelectionPalette();
    this.refreshInspector();
    if (openEditor && first) {
      const mark = this.pages.get(first.page)?.markHost?.querySelector<HTMLElement>(`[data-annotation-id="${first.id}"]`);
      if (mark) this.openEditor(first, mark);
    }
  }

  private renderMarks(pageNumber: number): void {
    const state = this.pages.get(pageNumber);
    if (!state?.mounted || !state.markHost) return;
    const markHost = state.markHost;
    state.markGeneration++;
    if (state.markFrame) window.cancelAnimationFrame(state.markFrame);
    state.markFrame = undefined;
    state.markHitGrid = undefined;
    state.markWideHits = undefined;
    this.releaseCanvases(markHost);
    markHost.empty();
    const annotations = this.index.onPage(pageNumber);
    const rectCount = annotations.reduce((total, annotation) => total + annotation.rects.length, 0);
    const domMarkLimit = this.mobileRuntime ? MOBILE_MAX_DOM_MARK_RECTS : MAX_DOM_MARK_RECTS;
    if (rectCount > domMarkLimit) {
      this.renderDenseMarks(state, annotations, state.markGeneration);
      return;
    }
    for (const annotation of annotations) {
      for (let rectIndex = 0; rectIndex < annotation.rects.length; rectIndex++) {
        const rect = annotation.rects[rectIndex];
        const mark = markHost.createDiv({ cls: `lumen-mark style-${annotation.style}` });
        if (annotation.kind === "page-note") {
          mark.addClass("is-page-note");
          mark.setAttribute("aria-label", `Page ${annotation.page} note`);
          setIcon(mark, "sticky-note");
        }
        mark.dataset.annotationId = annotation.id;
        if (this.mobileRuntime) {
          if (rectIndex === 0) {
            mark.tabIndex = 0;
            mark.setAttribute("role", "button");
            mark.setAttribute("aria-label", `${annotation.kind === "page-note" ? "Page note" : markLabel(annotation.style)} on page ${annotation.page}`);
          } else mark.setAttribute("aria-hidden", "true");
        }
        mark.style.setProperty("--mark-color", annotation.color);
        mark.style.left = `${rect.x * 100}%`;
        mark.style.top = `${rect.y * 100}%`;
        mark.style.width = `${rect.width * 100}%`;
        mark.style.height = `${rect.height * 100}%`;
      }
    }
  }

  private renderDenseMarks(state: PageState, annotations: PdfAnnotation[], generation: number): void {
    if (!state.stage || !state.markHost) return;
    const width = Math.max(1, state.stage.clientWidth);
    const height = Math.max(1, state.stage.clientHeight);
    const canvas = state.markHost.createEl("canvas", { cls: "lumen-dense-mark-canvas" });
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const desiredPixels = width * height * dpr * dpr;
    const markCanvasPixelLimit = this.mobileRuntime ? MOBILE_MAX_MARK_CANVAS_PIXELS : MAX_MARK_CANVAS_PIXELS;
    const factor = desiredPixels > markCanvasPixelLimit ? Math.sqrt(markCanvasPixelLimit / desiredPixels) : 1;
    canvas.width = Math.max(1, Math.floor(width * dpr * factor));
    canvas.height = Math.max(1, Math.floor(height * dpr * factor));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    if (!context) {
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
      return;
    }
    context.scale(canvas.width / width, canvas.height / height);
    const hitGrid = new Map<number, PdfAnnotation[]>();
    const wideHits: PdfAnnotation[] = [];
    state.markHitGrid = hitGrid;
    state.markWideHits = wideHits;
    let annotationIndex = 0;
    let rectIndex = 0;

    const drawChunk = () => {
      if (!state.mounted || generation !== state.markGeneration) return;
      let drawn = 0;
      const frameBudget = this.mobileRuntime
        ? (this.isScrolling ? MOBILE_MARK_RECTS_PER_SCROLL_FRAME : MOBILE_MARK_RECTS_PER_FRAME)
        : (this.isScrolling ? MARK_RECTS_PER_SCROLL_FRAME : MARK_RECTS_PER_FRAME);
      while (annotationIndex < annotations.length && drawn < frameBudget) {
        const annotation = annotations[annotationIndex];
        while (rectIndex < annotation.rects.length && drawn < frameBudget) {
          const rect = annotation.rects[rectIndex++];
          this.drawDenseMark(context, annotation, rect, width, height);
          this.addDenseHit(hitGrid, wideHits, annotation, rect);
          drawn++;
        }
        if (rectIndex >= annotation.rects.length) {
          annotationIndex++;
          rectIndex = 0;
        }
      }
      if (annotationIndex < annotations.length) state.markFrame = window.requestAnimationFrame(drawChunk);
      else state.markFrame = undefined;
    };
    drawChunk();
  }

  private drawDenseMark(
    context: CanvasRenderingContext2D,
    annotation: PdfAnnotation,
    rect: NormalizedRect,
    pageWidth: number,
    pageHeight: number,
  ): void {
    const x = rect.x * pageWidth;
    const y = rect.y * pageHeight;
    const width = rect.width * pageWidth;
    const height = rect.height * pageHeight;
    context.save();
    context.fillStyle = annotation.color;
    context.strokeStyle = annotation.color;
    context.lineWidth = annotation.style === "underline" || annotation.style === "dashed" || annotation.style === "dotted" ? 3 : 2;
    if (annotation.kind === "page-note") {
      const size = 26;
      context.globalAlpha = 1;
      context.beginPath();
      context.roundRect(x, y, size, size, 7);
      context.fill();
      context.strokeStyle = "rgba(20,20,20,.62)";
      context.stroke();
      context.beginPath();
      context.moveTo(x + 7, y + 8);
      context.lineTo(x + 19, y + 8);
      context.moveTo(x + 7, y + 13);
      context.lineTo(x + 16, y + 13);
      context.stroke();
    } else if (annotation.style === "highlight") {
      context.globalAlpha = .30;
      context.fillRect(x, y, width, height);
    } else if (annotation.style === "box") {
      context.globalAlpha = .12;
      context.fillRect(x, y, width, height);
      context.globalAlpha = 1;
      context.strokeRect(x + 1, y + 1, Math.max(0, width - 2), Math.max(0, height - 2));
    } else if (annotation.style === "strike") {
      context.beginPath();
      context.moveTo(x, y + height / 2);
      context.lineTo(x + width, y + height / 2);
      context.stroke();
    } else {
      if (annotation.style === "comment") {
        context.globalAlpha = .15;
        context.fillRect(x, y, width, height);
        context.globalAlpha = 1;
      }
      if (annotation.style === "dashed") context.setLineDash([6, 4]);
      if (annotation.style === "dotted" || annotation.style === "comment") {
        context.setLineDash([1, 4]);
        context.lineCap = "round";
      }
      context.beginPath();
      context.moveTo(x, y + height - 1.5);
      context.lineTo(x + width, y + height - 1.5);
      context.stroke();
    }
    context.restore();
  }

  private addDenseHit(
    grid: Map<number, PdfAnnotation[]>,
    wideHits: PdfAnnotation[],
    annotation: PdfAnnotation,
    rect: NormalizedRect,
  ): void {
    const padding = annotation.kind === "page-note" ? 1 : 0;
    const left = clamp(Math.floor(rect.x * MARK_HIT_GRID_SIZE) - padding, 0, MARK_HIT_GRID_SIZE - 1);
    const right = clamp(Math.floor((rect.x + rect.width) * MARK_HIT_GRID_SIZE) + padding, 0, MARK_HIT_GRID_SIZE - 1);
    const top = clamp(Math.floor(rect.y * MARK_HIT_GRID_SIZE) - padding, 0, MARK_HIT_GRID_SIZE - 1);
    const bottom = clamp(Math.floor((rect.y + rect.height) * MARK_HIT_GRID_SIZE) + padding, 0, MARK_HIT_GRID_SIZE - 1);
    if ((right - left + 1) * (bottom - top + 1) > 64) {
      if (wideHits.at(-1)?.id !== annotation.id) wideHits.push(annotation);
      return;
    }
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const key = row * MARK_HIT_GRID_SIZE + column;
        let values = grid.get(key);
        if (!values) grid.set(key, values = []);
        if (values.at(-1)?.id !== annotation.id) values.push(annotation);
      }
    }
  }

  private openDenseAnnotationAtPoint(event: MouseEvent, state: PageState): void {
    const annotation = this.denseAnnotationAtPoint(event, state);
    if (!annotation) return;
    event.preventDefault();
    event.stopPropagation();
    this.openEditorAtRect(annotation, new DOMRect(event.clientX, event.clientY, 1, 1));
  }

  private openDenseAnnotationMenuAtPoint(event: MouseEvent, state: PageState): void {
    const annotation = this.denseAnnotationAtPoint(event, state);
    if (!annotation) return;
    event.preventDefault();
    event.stopPropagation();
    this.showAnnotationMenu(event, annotation);
  }

  private denseAnnotationAtPoint(event: MouseEvent, state: PageState): PdfAnnotation | null {
    const grid = state.markHitGrid;
    if (!grid || !state.mounted || !state.stage) return null;
    const selection = this.mobileRuntime
      ? this.containerEl.ownerDocument.defaultView?.getSelection()
      : window.getSelection();
    if (selection && !selection.isCollapsed) return null;
    const bounds = state.stage.getBoundingClientRect();
    const x = clamp((event.clientX - bounds.left) / Math.max(1, bounds.width), 0, 1);
    const y = clamp((event.clientY - bounds.top) / Math.max(1, bounds.height), 0, 1);
    const column = clamp(Math.floor(x * MARK_HIT_GRID_SIZE), 0, MARK_HIT_GRID_SIZE - 1);
    const row = clamp(Math.floor(y * MARK_HIT_GRID_SIZE), 0, MARK_HIT_GRID_SIZE - 1);
    const candidates = [state.markWideHits ?? [], grid.get(row * MARK_HIT_GRID_SIZE + column) ?? []];
    const seen = new Set<string>();
    for (const group of candidates) {
      for (let index = group.length - 1; index >= 0; index--) {
        const annotation = group[index];
        if (seen.has(annotation.id)) continue;
        seen.add(annotation.id);
        const hit = annotation.rects.some(rect => {
          const extraX = annotation.kind === "page-note" ? 13 / Math.max(1, bounds.width) : 0;
          const extraY = annotation.kind === "page-note" ? 13 / Math.max(1, bounds.height) : 0;
          return x >= rect.x - extraX && x <= rect.x + rect.width + extraX
            && y >= rect.y - extraY && y <= rect.y + rect.height + extraY;
        });
        if (hit) return annotation;
      }
    }
    return null;
  }

  private showAnnotationMenu(event: MouseEvent, annotation: PdfAnnotation): void {
    this.annotationMenu(annotation).showAtMouseEvent(event);
  }

  private annotationMenu(annotation: PdfAnnotation): Menu {
    const menu = new Menu();
    menu.addItem(item => item
      .setTitle(annotation.kind === "page-note" ? "Copy link to annotation" : "Copy link to highlight")
      .setIcon("link")
      .onClick(() => void this.copyAnnotationLink(annotation)));
    if (this.mobileRuntime) {
      menu.addItem(item => item
        .setTitle("Edit annotation")
        .setIcon("pencil")
        .onClick(() => {
          const state = this.pages.get(annotation.page);
          if (state) this.openEditorAtRect(annotation, this.annotationClientRect(annotation, state));
        }));
    }
    return menu;
  }

  private beginMobileLongPress(event: PointerEvent): void {
    this.cancelMobileLongPress();
    if (!event.isPrimary || event.pointerType === "mouse" || event.button !== 0) return;
    const state = this.pageStateFromEvent(event);
    if (!state) return;
    const mark = event.target instanceof Element ? event.target.closest<HTMLElement>(".lumen-mark") : null;
    const annotation = mark?.dataset.annotationId
      ? this.index.get(mark.dataset.annotationId)
      : this.denseAnnotationAtPoint(event, state);
    if (!annotation) return;
    this.longPressPointerId = event.pointerId;
    this.longPressX = event.clientX;
    this.longPressY = event.clientY;
    this.longPressTimer = window.setTimeout(() => {
      this.longPressTimer = 0;
      this.longPressPointerId = null;
      this.suppressNextAnnotationClick = true;
      this.ignoreContextMenuUntil = Date.now() + 900;
      this.annotationMenu(annotation).showAtPosition({ x: this.longPressX, y: this.longPressY }, this.containerEl.ownerDocument);
      window.setTimeout(() => { this.suppressNextAnnotationClick = false; }, 900);
    }, MOBILE_LONG_PRESS_MS);
  }

  private moveMobileLongPress(event: PointerEvent): void {
    if (event.pointerId !== this.longPressPointerId) return;
    if (Math.hypot(event.clientX - this.longPressX, event.clientY - this.longPressY) > 10) this.cancelMobileLongPress();
  }

  private endMobileLongPress(pointerId: number): void {
    if (pointerId === this.longPressPointerId) this.cancelMobileLongPress();
  }

  private cancelMobileLongPress(): void {
    if (this.longPressTimer) window.clearTimeout(this.longPressTimer);
    this.longPressTimer = 0;
    this.longPressPointerId = null;
  }

  private async copyAnnotationLink(annotation: PdfAnnotation): Promise<void> {
    if (!this.file) return;
    const link = annotationMarkdownLink(this.app.vault.getName(), this.file.path, annotation);
    try {
      await this.writeClipboard(link);
      new Notice(annotation.kind === "page-note" ? "Annotation link copied." : "Highlight link copied.");
    } catch (error) {
      console.error("Lumen could not copy an annotation link", error);
      new Notice("Lumen could not copy the annotation link.");
    }
  }

  private annotationClientRect(annotation: PdfAnnotation, state: PageState): DOMRect {
    const stage = (state.stage ?? state.shell).getBoundingClientRect();
    const rect = annotation.rects[0] ?? { x: 0, y: 0, width: 0, height: 0 };
    return new DOMRect(
      stage.left + rect.x * stage.width,
      stage.top + rect.y * stage.height,
      Math.max(1, rect.width * stage.width),
      Math.max(1, rect.height * stage.height),
    );
  }

  private openEditor(annotation: PdfAnnotation, anchor: HTMLElement): void {
    this.openEditorAtRect(annotation, anchor.getBoundingClientRect());
  }

  private openEditorAtRect(annotation: PdfAnnotation, rect: DOMRect): void {
    if (this.extensionGroupId) this.finishExtension();
    this.closeSelectionPalette();
    this.closeEditor();
    const editor = this.detachedDocument().body.createDiv({ cls: `lumen-mark-editor theme-${this.theme}` });
    this.prepareDetachedSurface(editor);
    if (this.mobileRuntime) {
      editor.setAttribute("role", "dialog");
      editor.setAttribute("aria-label", `Edit annotation on page ${annotation.page}`);
      editor.tabIndex = -1;
    }
    this.editor = editor;
    const heading = editor.createDiv({ cls: "lumen-editor-heading" });
    this.createEditablePageNumber(heading, annotation, "Page ", "lumen-editor-page-number");
    heading.append(iconButton("x", "Close editor", () => this.closeEditor()));
    this.populateEditor(editor, annotation, true);
    if (this.mobileRuntime) {
      window.setTimeout(() => editor.focus({ preventScroll: true }), 0);
      return;
    }
    const width = 330;
    editor.style.left = `${clamp(rect.left, 12, window.innerWidth - width - 12)}px`;
    editor.style.top = `${clamp(rect.bottom + 10, 12, window.innerHeight - 410)}px`;
  }

  private populateEditor(container: HTMLElement, annotation: PdfAnnotation, compact: boolean): void {
    const colors = container.createDiv({ cls: "lumen-color-row" });
    for (const color of MARK_COLORS) {
      const chip = colors.createEl("button", { cls: "lumen-color-chip", attr: { "aria-label": `Use ${color}` } });
      chip.style.setProperty("--mark-color", color);
      chip.classList.toggle("is-active", annotation.color === color);
      chip.addEventListener("click", () => {
        this.mutateAnnotation(annotation.id, { color });
        colors.querySelectorAll(".lumen-color-chip").forEach(item => item.classList.toggle("is-active", item === chip));
      });
    }
    if (annotation.kind !== "page-note") {
      const styles = container.createDiv({ cls: "lumen-style-row" });
      for (const [style, icon] of [["highlight", "highlighter"], ["underline", "underline"], ["dashed", "minus"], ["dotted", "ellipsis"], ["strike", "strikethrough"], ["box", "square"], ["comment", "message-square"]] as const) {
        const button = iconButton(icon, markLabel(style), () => {
          this.mutateAnnotation(annotation.id, { style });
          styles.querySelectorAll(".lumen-icon-button").forEach(item => item.classList.toggle("is-active", item === button));
        });
        button.classList.toggle("is-active", annotation.style === style);
        styles.append(button);
      }
    }
    if (annotation.kind !== "page-note") {
      const quote = container.createDiv({ cls: "lumen-editor-quote", text: annotation.quote, attr: { tabindex: "0", "aria-label": "Quoted text" } });
      if (compact) quote.classList.add("is-compact");
    }
    const note = container.createEl("textarea", { cls: "lumen-note-input", attr: { placeholder: annotation.kind === "page-note" ? "Page note…" : "Add a note…", "aria-label": annotation.kind === "page-note" ? "Page note" : "Annotation note" } });
    note.value = annotation.note;
    const tags = container.createEl("input", { cls: "lumen-tags-input", attr: { placeholder: "Tags, separated by commas", "aria-label": "Annotation tags" } });
    tags.value = annotation.tags.join(", ");
    const save = () => {
      this.mutateAnnotation(annotation.id, { note: note.value, tags: parseTags(tags.value) }, false, false);
    };
    note.addEventListener("input", save);
    tags.addEventListener("input", save);
    const actions = container.createDiv({ cls: "lumen-editor-actions" });
    actions.append(iconButton("copy", "Copy quoted text", () => void this.writeClipboard(annotation.quote)));
    if (annotation.kind !== "page-note") {
      actions.append(iconButton("scan-text", "Extend annotation", () => this.beginExtension(annotation)));
    }
    if (compact) actions.append(iconButton("panel-right-open", "Open in inspector", () => {
      if (!this.inspector.classList.contains("is-open")) this.toggleInspector();
      this.openInspectorDetail(annotation.id);
      this.closeEditor();
    }));
    const remove = iconButton("trash-2", "Delete annotation", () => this.deleteAnnotation(annotation.id));
    remove.addClass("is-danger");
    actions.append(remove);
  }

  private createEditablePageNumber(parent: HTMLElement, annotation: PdfAnnotation, prefix: string, className: string): HTMLSpanElement {
    const label = parent.createSpan({ cls: className, text: this.annotationPageLabel(annotation, prefix) });
    label.dataset.annotationId = annotation.id;
    label.dataset.pagePrefix = prefix;
    label.tabIndex = 0;
    label.setAttribute("role", "button");
    label.setAttribute("aria-label", `Edit ${this.annotationPageLabel(annotation, "page number ")}`);
    const startEditing = (event: Event) => {
      event.stopPropagation();
      this.beginPageNumberEdit(label, annotation, prefix);
    };
    label.addEventListener("click", startEditing);
    label.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      startEditing(event);
    });
    return label;
  }

  private beginPageNumberEdit(
    label: HTMLElement,
    annotation: PdfAnnotation,
    prefix: string,
    refreshInspectorAfterSave = false,
  ): void {
    if (!label.isConnected) return;
    const input = label.createEl("input", { cls: "lumen-page-number-input" });
    input.type = "text";
    input.maxLength = 40;
    input.value = this.annotationPageEditValue(annotation);
    input.setAttribute("aria-label", "Page number");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.addEventListener("click", event => event.stopPropagation());
    let userEdited = false;
    input.addEventListener("input", () => { userEdited = true; });
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    label.replaceWith(input);
    let finished = false;
    const finish = (save: boolean) => {
      if (finished) return;
      finished = true;
      if (save && userEdited) {
        const pageLabel = normalizePageLabel(input.value);
        this.mutateAnnotation(annotation.id, { pageLabel: pageLabel || undefined }, false, false);
      }
      if (refreshInspectorAfterSave) {
        this.refreshInspector();
        return;
      }
      const latest = this.index.get(annotation.id) ?? annotation;
      label.textContent = this.annotationPageLabel(latest, prefix);
      label.setAttribute("aria-label", `Edit ${this.annotationPageLabel(latest, "page number ")}`);
      input.replaceWith(label);
      if (save && userEdited) this.refreshInspector();
    };
    input.addEventListener("blur", () => finish(true));
    input.focus();
    input.select();
  }

  private beginExtension(annotation: PdfAnnotation): void {
    if (annotation.kind === "page-note") return;
    this.extensionGroupId = this.index.groupId(annotation);
    this.rootEl.addClass("is-extending-annotation");
    this.closeEditor();
    new Notice("Select more PDF text, on this page or another page, then confirm the extension.");
  }

  private mutateAnnotation(id: string, patch: Partial<PdfAnnotation>, rerenderInspector = true, rerenderMarks = true): void {
    const members = this.index.inGroup(id);
    if (!members.length || !this.bundle) return;
    const now = Date.now();
    const pages = new Set<number>();
    for (const current of members) {
      const updated = { ...current, ...patch, updatedAt: now };
      this.index.put(updated);
      this.bundle.repository.queue({ op: "put", annotation: updated });
      pages.add(updated.page);
    }
    if (rerenderMarks) for (const page of pages) this.renderMarks(page);
    if (rerenderInspector) this.refreshInspector();
  }

  private deleteAnnotation(id: string): void {
    const members = this.index.inGroup(id);
    if (!members.length || !this.bundle) return;
    const now = Date.now();
    const pages = new Set<number>();
    for (const current of members) {
      this.index.remove(current.id);
      this.bundle.repository.queue({ op: "remove", id: current.id, at: now });
      pages.add(current.page);
    }
    for (const page of pages) this.renderMarks(page);
    this.closeEditor();
    this.inspector.querySelector(".lumen-inspector-detail")?.remove();
    this.refreshInspector();
  }

  private filteredAnnotations(): PdfAnnotation[] {
    const query = this.inspectorQuery?.value.trim().toLowerCase() ?? "";
    const key = `${this.activeFilter}\u0000${this.activeColor}\u0000${this.inspectorSort}\u0000${query}`;
    if (this.inspectorCacheRevision === this.index.version && this.inspectorCacheKey === key) return this.inspectorCache;
    const all = this.index.logicalAll();
    this.inspectorCache = this.activeFilter === "all" && this.activeColor === "all" && !query
      ? all.slice()
      : all.filter(item => {
        if (this.activeFilter === "highlights" && item.kind === "page-note") return false;
        if (this.activeFilter === "notes" && !item.note) return false;
        if (this.activeColor !== "all" && item.color !== this.activeColor) return false;
        if (!query) return true;
        return this.index.matches(item, query);
      });
    if (this.inspectorSort === "newest") this.inspectorCache.reverse();
    else if (this.inspectorSort === "page") this.inspectorCache.sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
    this.inspectorCacheRevision = this.index.version;
    this.inspectorCacheKey = key;
    return this.inspectorCache;
  }

  private usesDirectInspectorWindow(): boolean {
    const query = this.inspectorQuery?.value.trim() ?? "";
    return this.activeFilter === "all"
      && this.activeColor === "all"
      && this.inspectorSort !== "page"
      && !query;
  }

  private inspectorItemCount(): number {
    return this.usesDirectInspectorWindow() ? this.index.logicalSize : this.filteredAnnotations().length;
  }

  private refreshInspector(skipLayoutRead = false): void {
    if (!this.inspectorList) return;
    this.annotationCount.textContent = String(this.index.logicalSize);
    if (!this.inspector.classList.contains("is-open")) {
      this.inspectorList.empty();
      this.inspector.querySelector(".lumen-inspector-detail")?.remove();
      return;
    }
    if (!skipLayoutRead) {
      const virtualHeight = this.inspectorVirtualHeight(this.inspectorItemCount());
      this.inspectorList.scrollTop = Math.min(this.inspectorList.scrollTop, Math.max(0, virtualHeight - this.inspectorList.clientHeight));
    }
    this.renderInspectorWindow(skipLayoutRead ? 500 : undefined, skipLayoutRead ? 0 : undefined);
  }

  private inspectorVirtualHeight(itemCount: number): number {
    return Math.min(itemCount * CARD_HEIGHT, MAX_INSPECTOR_SCROLL_HEIGHT);
  }

  private appendInspectorSearchText(container: HTMLElement, value: string, query: string, context?: number): void {
    const lowerValue = query ? value.toLowerCase() : "";
    const matchAt = query ? lowerValue.indexOf(query) : -1;
    if (matchAt < 0) {
      container.textContent = value;
      return;
    }
    // Cards clamp long quotes and notes. Put the first match near the start so
    // it stays visible, and bound the number of mark nodes for large quotes.
    const start = context === undefined ? 0 : Math.max(0, matchAt - context);
    const end = context === undefined ? value.length
      : Math.min(value.length, Math.max(start + 160, matchAt + query.length + 48));
    const doc = container.ownerDocument;
    if (start) container.append(doc.createTextNode("…"));
    let cursor = start;
    for (let found = lowerValue.indexOf(query, cursor); found >= 0 && found + query.length <= end;
      found = lowerValue.indexOf(query, cursor)) {
      if (found > cursor) container.append(doc.createTextNode(value.slice(cursor, found)));
      container.createEl("mark", { text: value.slice(found, found + query.length) });
      cursor = found + query.length;
    }
    if (cursor < end) container.append(doc.createTextNode(value.slice(cursor, end)));
    if (end < value.length) container.append(doc.createTextNode("…"));
  }

  private renderInspectorWindow(viewportOverride?: number, scrollTopOverride?: number): void {
    const query = this.inspectorQuery?.value.trim().toLowerCase() ?? "";
    const directWindow = this.usesDirectInspectorWindow();
    const filteredItems = directWindow ? null : this.filteredAnnotations();
    const itemCount = directWindow ? this.index.logicalSize : filteredItems?.length ?? 0;
    // Read current layout before replacing the cards. Initial opening passes
    // explicit values, so it performs no synchronous layout reads at all.
    const scrollTop = scrollTopOverride ?? this.inspectorList.scrollTop;
    if (!itemCount) {
      this.inspectorList.empty();
      this.inspectorList.createDiv({ cls: "lumen-empty", text: "No matching annotations" });
      return;
    }
    const viewport = (viewportOverride ?? this.inspectorList.clientHeight) || 500;
    const logicalHeight = itemCount * CARD_HEIGHT;
    const virtualHeight = this.inspectorVirtualHeight(itemCount);
    const visibleCount = Math.max(1, Math.ceil(viewport / CARD_HEIGHT));
    const maxAnchor = Math.max(0, itemCount - visibleCount);
    const scrollRange = Math.max(1, virtualHeight - viewport);
    const anchor = logicalHeight <= virtualHeight
      ? Math.floor(scrollTop / CARD_HEIGHT)
      : Math.round((scrollTop / scrollRange) * maxAnchor);
    const cardOverscan = this.mobileRuntime ? MOBILE_CARD_OVERSCAN : CARD_OVERSCAN;
    const start = Math.max(0, anchor - cardOverscan);
    const end = Math.min(itemCount, anchor + visibleCount + cardOverscan);
    const windowItems = directWindow
      ? this.index.logicalSlice(start, end, this.inspectorSort === "newest")
      : filteredItems?.slice(start, end) ?? [];
    // Keep the scroll extent mounted while replacing virtual cards. Removing
    // the spacer on each scroll collapses scrollHeight and clamps scrollTop
    // to zero in Chromium/WebViews, so the scrollbar jumps back (issue #14).
    let spacer = this.inspectorList.querySelector<HTMLElement>(":scope > .lumen-virtual-spacer");
    if (!spacer) {
      this.inspectorList.empty();
      spacer = this.inspectorList.createDiv({ cls: "lumen-virtual-spacer" });
    }
    spacer.style.height = `${virtualHeight}px`;
    let window = spacer.querySelector<HTMLElement>(":scope > .lumen-virtual-window");
    if (!window) window = spacer.createDiv({ cls: "lumen-virtual-window" });
    else window.empty();
    const windowHeight = (end - start) * CARD_HEIGHT;
    const windowTop = logicalHeight <= virtualHeight
      ? start * CARD_HEIGHT
      : clamp(scrollTop - cardOverscan * CARD_HEIGHT, 0, Math.max(0, virtualHeight - windowHeight));
    window.style.transform = `translateY(${windowTop}px)`;
    for (let offset = 0; offset < windowItems.length; offset++) {
      const item = windowItems[offset];
      const card = window.createDiv({ cls: "lumen-annotation-card" });
      card.classList.toggle("has-note", Boolean(item.note));
      if (this.mobileRuntime) {
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", `Open annotation on page ${item.page}`);
      }
      card.style.top = `${offset * CARD_HEIGHT + 4}px`;
      card.style.setProperty("--mark-color", item.color);
      const meta = card.createDiv({ cls: "lumen-card-meta" });
      const pageLabel = this.annotationPageLabel(item, "p.");
      const pageNumber = meta.createEl("strong", { cls: "lumen-card-page-number" });
      pageNumber.dataset.annotationId = item.id;
      this.appendInspectorSearchText(pageNumber, pageLabel, query);
      pageNumber.tabIndex = 0;
      pageNumber.setAttribute("role", "button");
      pageNumber.setAttribute("aria-label", `Edit ${this.annotationPageLabel(item, "page number ")}`);
      pageNumber.addEventListener("click", event => {
        event.stopPropagation();
        this.beginPageNumberEdit(pageNumber, item, "p.", true);
      });
      pageNumber.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        this.beginPageNumberEdit(pageNumber, item, "p.", true);
      });
      const editPage = iconButton("pencil", "Edit page number", () => {
        this.beginPageNumberEdit(pageNumber, item, "p.", true);
      });
      editPage.addClass("lumen-page-label-edit");
      meta.append(editPage);
      meta.createSpan({ text: item.kind === "page-note" ? "page note" : item.note ? "note" : markLabel(item.style) });
      if (query) {
        const tags = item.tags.join(" ");
        if (tags.toLowerCase().includes(query)
          && ![pageLabel, item.quote, item.note].some(value => value.toLowerCase().includes(query))) {
          const tagLabel = meta.createSpan({ cls: "lumen-card-search-tags" });
          tagLabel.append(tagLabel.ownerDocument.createTextNode("tag: "));
          this.appendInspectorSearchText(tagLabel.createSpan(), tags, query, 0);
        }
      }
      if (this.mobileRuntime) {
        const edit = iconButton("pencil", "Edit annotation", () => this.openInspectorDetail(item.id));
        edit.addClass("lumen-card-edit");
        edit.addEventListener("keydown", event => event.stopPropagation());
        meta.append(edit);
      }
      if (item.kind !== "page-note") {
        this.appendInspectorSearchText(card.createDiv({ cls: "lumen-card-quote" }), item.quote, query, 24);
      }
      if (item.note || item.kind === "page-note") {
        this.appendInspectorSearchText(card.createDiv({ cls: "lumen-card-note" }), item.note || "Page note", query, 24);
      }
      const activate = () => {
        this.goToPage(item.page, "smooth", this.mobileRuntime ? item.rects[0]?.y : undefined);
        this.flashAnnotation(item.id);
        if (this.mobileRuntime) {
          if (this.inspector.classList.contains("is-open")) this.toggleInspector();
        } else this.openInspectorDetail(item.id);
      };
      card.addEventListener("click", activate);
      if (this.mobileRuntime) card.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate();
      });
    }
  }

  private openInspectorDetail(id: string): void {
    const annotation = this.index.get(id) ?? this.index.inGroup(id)[0];
    if (!annotation) return;
    this.inspector.querySelector(".lumen-inspector-detail")?.remove();
    const detail = this.inspector.createDiv({ cls: "lumen-inspector-detail" });
    const header = detail.createDiv({ cls: "lumen-panel-header" });
    header.append(iconButton("arrow-left", "Back to annotations", () => {
      detail.remove();
      this.refreshInspector();
    }));
    this.createEditablePageNumber(header, annotation, "Page ", "lumen-detail-page-number");
    this.populateEditor(detail, annotation, false);
  }

  private flashAnnotation(id: string): void {
    window.setTimeout(() => {
      const members = this.index.inGroup(id);
      for (const annotation of members) {
        const marks = this.rootEl.querySelectorAll<HTMLElement>(`[data-annotation-id="${annotation.id}"]`);
        marks.forEach(mark => mark.classList.add("is-flashing"));
        window.setTimeout(() => marks.forEach(mark => mark.classList.remove("is-flashing")), 900);
      }
    }, 420);
  }

  private annotationPageValue(annotation: PdfAnnotation): string {
    const members = this.index.inGroup(annotation.id);
    const customLabel = members.find(item => item.pageLabel?.trim())?.pageLabel?.trim();
    return displayPageNumber(
      members.map(item => item.page),
      customLabel,
      this.showPrintedPageNumbers,
      this.pdfPageLabels,
    ) || String(annotation.page);
  }

  private annotationPageEditValue(annotation: PdfAnnotation): string {
    return this.annotationPageValue(annotation);
  }

  private annotationPageLabel(annotation: PdfAnnotation, prefix: string): string {
    return `${prefix}${this.annotationPageValue(annotation)}`;
  }

  private async runSearch(rawQuery: string): Promise<void> {
    const query = rawQuery.trim();
    const generation = ++this.searchGeneration;
    this.searchResults.empty();
    this.clearSearchFlashes();
    if (query.length < 2 || !this.pdfDocument) return;
    this.searchResults.createDiv({ cls: "lumen-search-status", text: "Searching…" });
    const lower = query.toLocaleLowerCase();
    const hits: SearchHit[] = [];
    for (let pageNumber = 1; pageNumber <= this.pdfDocument.numPages; pageNumber++) {
      if (generation !== this.searchGeneration) return;
      if (hits.length >= 2000) break;
      try {
        const pageData = await this.getSearchablePageText(pageNumber);
        const haystack = pageData.text.toLocaleLowerCase();
        let from = 0;
        while (hits.length < 2000) {
          const index = haystack.indexOf(lower, from);
          if (index < 0) break;
          const end = index + query.length;
          hits.push({
            page: pageNumber,
            start: index,
            end,
            before: pageData.text.slice(Math.max(0, index - 110), index),
            match: pageData.text.slice(index, end),
            after: pageData.text.slice(end, end + 150),
            rects: this.searchRectsForRange(pageData.spans, index, end),
          });
          from = index + Math.max(1, query.length);
        }
      } catch { /* continue past malformed page text */ }
      const yieldInterval = this.mobileRuntime ? 3 : 6;
      if (pageNumber % yieldInterval === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    if (generation !== this.searchGeneration) return;
    this.renderSearchHits(hits);
  }

  private async getSearchablePageText(pageNumber: number): Promise<SearchPageData> {
    const cached = this.pageTextCache.get(pageNumber);
    if (cached !== undefined) {
      // Refresh insertion order so repeated searches retain recently used
      // pages rather than the first pages encountered in the document.
      this.pageTextCache.delete(pageNumber);
      this.pageTextCache.set(pageNumber, cached);
      return cached;
    }
    const pdfDocument = this.pdfDocument;
    if (!pdfDocument) return { text: "", spans: [] };
    const page = await pdfDocument.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    let text = "";
    const spans: QuoteTextSpan[] = [];
    for (const raw of content.items) {
      if (!isPdfTextItem(raw)) continue;
      const item = raw;
      const value = normalizeSearchText(item.str ?? "").text;
      if (!value) continue;
      if (text) text += " ";
      const start = text.length;
      text += value;
      const transform: unknown[] = item.transform;
      const x = finiteNumber(transform[4]);
      const y = finiteNumber(transform[5]);
      const width = Math.max(finiteNumber(item.width), 1);
      const height = Math.max(finiteNumber(item.height, Math.hypot(finiteNumber(transform[2]), finiteNumber(transform[3]))), 1);
      const converted = rectangleValues(viewport.convertToViewportRectangle([x, y, x + width, y + height]));
      if (!converted) continue;
      const left = Math.min(converted[0], converted[2]);
      const right = Math.max(converted[0], converted[2]);
      const top = Math.min(converted[1], converted[3]);
      const bottom = Math.max(converted[1], converted[3]);
      spans.push({
        start,
        end: text.length,
        rect: {
          x: clamp(left / viewport.width, 0, 1),
          y: clamp(top / viewport.height, 0, 1),
          width: clamp((right - left) / viewport.width, 0, 1),
          height: clamp((bottom - top) / viewport.height, 0, 1),
        },
      });
    }
    const data = { text, spans };
    this.cacheSearchPage(pageNumber, data);
    if (!this.pages.get(pageNumber)?.mounted) page.cleanup?.();
    return data;
  }

  private cacheSearchPage(pageNumber: number, data: SearchPageData): void {
    const maxChars = this.mobileRuntime ? MOBILE_MAX_SEARCH_CACHE_CHARS : MAX_SEARCH_CACHE_CHARS;
    const maxSpans = this.mobileRuntime ? MOBILE_MAX_SEARCH_CACHE_SPANS : MAX_SEARCH_CACHE_SPANS;
    if (data.text.length > maxChars || data.spans.length > maxSpans) return;
    while (this.pageTextCache.size
      && (this.pageTextCacheChars + data.text.length > maxChars
        || this.pageTextCacheSpans + data.spans.length > maxSpans)) {
      let oldestPage: number | undefined;
      for (const pageNumber of this.pageTextCache.keys()) {
        oldestPage = pageNumber;
        break;
      }
      if (oldestPage === undefined) break;
      const oldest = this.pageTextCache.get(oldestPage);
      this.pageTextCache.delete(oldestPage);
      if (oldest) {
        this.pageTextCacheChars -= oldest.text.length;
        this.pageTextCacheSpans -= oldest.spans.length;
      }
    }
    this.pageTextCache.set(pageNumber, data);
    this.pageTextCacheChars += data.text.length;
    this.pageTextCacheSpans += data.spans.length;
  }

  private searchRectsForRange(spans: QuoteTextSpan[], start: number, end: number): NormalizedRect[] {
    return spans.filter(span => span.end > start && span.start < end).map(span => {
      const overlapStart = Math.max(span.start, start);
      const overlapEnd = Math.min(span.end, end);
      const length = Math.max(1, span.end - span.start);
      const startRatio = (overlapStart - span.start) / length;
      return {
        ...span.rect,
        x: span.rect.x + span.rect.width * startRatio,
        width: span.rect.width * ((overlapEnd - overlapStart) / length),
      };
    }).filter(rect => rect.width > 0 && rect.height > 0);
  }

  private renderSearchHits(hits: SearchHit[]): void {
    this.searchResults.empty();
    this.searchHitsByPage.clear();
    this.activeSearchHit = null;
    if (!hits.length) {
      this.searchResults.createDiv({ cls: "lumen-empty", text: "No matches" });
      return;
    }
    for (const hit of hits) {
      let pageHits = this.searchHitsByPage.get(hit.page);
      if (!pageHits) this.searchHitsByPage.set(hit.page, pageHits = []);
      pageHits.push(hit);
    }
    for (const state of this.mountedPages) this.renderSearchMarks(state.pageNumber);
    const cardLimit = this.mobileRuntime ? MOBILE_MAX_SEARCH_RESULT_CARDS : 160;
    const resultStatus = `${hits.length} match${hits.length === 1 ? "" : "es"}`
      + (this.mobileRuntime && hits.length > cardLimit ? ` · first ${cardLimit} shown` : "");
    this.searchResults.createDiv({ cls: "lumen-search-status", text: resultStatus });
    const doc = this.mobileRuntime ? this.containerEl.ownerDocument : document;
    for (const hit of hits.slice(0, cardLimit)) {
      const card = this.searchResults.createDiv({ cls: "lumen-search-card" });
      if (this.mobileRuntime) {
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", `Open search result on page ${hit.page}`);
      }
      card.createDiv({ cls: "lumen-card-meta", text: `p.${hit.page}` });
      const excerpt = card.createDiv({ cls: "lumen-search-excerpt" });
      excerpt.append(doc.createTextNode(hit.before));
      excerpt.createEl("mark", { text: hit.match });
      excerpt.append(doc.createTextNode(hit.after));
      const activate = () => {
        this.activeSearchHit = hit;
        this.goToPage(hit.page, "smooth", hit.rects[0]?.y);
        const state = this.pages.get(hit.page);
        if (state) {
          if (state.canvasReady) this.renderSearchMarks(hit.page);
          else void this.mountPage(state, true).then(() => this.renderSearchMarks(hit.page));
        }
        state?.shell.classList.add("is-search-flash");
        window.setTimeout(() => state?.shell.classList.remove("is-search-flash"), 850);
        if (this.mobileRuntime) this.closeSearchPanel(true);
      };
      card.addEventListener("click", activate);
      if (this.mobileRuntime) card.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        activate();
      });
    }
  }

  private renderSearchMarks(pageNumber: number): void {
    const state = this.pages.get(pageNumber);
    if (!state?.mounted || !state.searchHost) return;
    const searchHost = state.searchHost;
    searchHost.empty();
    const pageHits = this.searchHitsByPage.get(pageNumber) ?? [];
    const ordered = this.activeSearchHit?.page === pageNumber
      ? [this.activeSearchHit, ...pageHits.filter(hit => hit !== this.activeSearchHit)]
      : pageHits;
    let rendered = 0;
    const rectLimit = this.mobileRuntime ? MOBILE_MAX_SEARCH_RECTS_PER_PAGE : MAX_SEARCH_RECTS_PER_PAGE;
    for (const hit of ordered) {
      const exactRects = state.textReady ? this.searchRectsForRenderedRange(state, hit.start, hit.end) : null;
      for (const rect of exactRects ?? hit.rects) {
        if (rendered >= rectLimit) return;
        const mark = searchHost.createDiv({ cls: "lumen-search-match" });
        mark.classList.toggle("is-current", hit === this.activeSearchHit);
        mark.style.left = `${rect.x * 100}%`;
        mark.style.top = `${rect.y * 100}%`;
        mark.style.width = `${rect.width * 100}%`;
        mark.style.height = `${rect.height * 100}%`;
        rendered++;
      }
    }
  }

  private searchRectsForRenderedRange(state: PageState, start: number, end: number): NormalizedRect[] | null {
    if (!state.stage || !state.searchTextRuns?.length || end <= start) return null;
    const stageRect = state.stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return null;
    const rects: NormalizedRect[] = [];
    let coveredUntil = start;
    let low = 0;
    let high = state.searchTextRuns.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (state.searchTextRuns[middle].end <= start) low = middle + 1;
      else high = middle;
    }
    for (let index = low; index < state.searchTextRuns.length; index++) {
      const run = state.searchTextRuns[index];
      if (run.start >= end) break;
      const overlapStart = Math.max(start, run.start);
      const overlapEnd = Math.min(end, run.end);
      // A one-character gap is the synthetic space inserted between PDF text
      // items. A larger gap means a rendered run is unavailable, so retain the
      // complete approximate mark rather than showing partial exact geometry.
      if (overlapStart - coveredUntil > 1) return null;
      const localStart = overlapStart - run.start;
      const localEnd = overlapEnd - run.start;
      if (localEnd <= localStart) return null;
      const rawStart = run.charStarts[localStart];
      const rawEnd = run.charEnds[localEnd - 1];
      if (rawStart === undefined || rawEnd === undefined || rawEnd <= rawStart || rawEnd > (run.element.textContent?.length ?? 0)) return null;
      // Fitted runs hold one text node per word; measure each node's own part
      // so wrapper boxes are never counted alongside their text.
      const clientRects: DOMRect[] = [];
      for (const slice of textNodeSlices(run.element, rawStart, rawEnd)) {
        const range = (this.mobileRuntime ? this.containerEl.ownerDocument : document).createRange();
        range.setStart(slice.node, slice.start);
        range.setEnd(slice.node, slice.end);
        clientRects.push(...Array.from(range.getClientRects()));
      }
      if (!clientRects.length) return null;
      for (const clientRect of clientRects) {
        const left = Math.max(clientRect.left, stageRect.left);
        const right = Math.min(clientRect.right, stageRect.right);
        const top = Math.max(clientRect.top, stageRect.top);
        const bottom = Math.min(clientRect.bottom, stageRect.bottom);
        if (right <= left || bottom <= top) continue;
        rects.push({
          x: (left - stageRect.left) / stageRect.width,
          y: (top - stageRect.top) / stageRect.height,
          width: (right - left) / stageRect.width,
          height: (bottom - top) / stageRect.height,
        });
      }
      coveredUntil = overlapEnd;
    }
    if (end - coveredUntil > 1 || !rects.length) return null;
    return this.coalesceSelectionRects(rects);
  }

  private clearSearchFlashes(): void {
    this.rootEl?.querySelectorAll(".is-search-flash").forEach(element => element.classList.remove("is-search-flash"));
    this.searchHitsByPage.clear();
    this.activeSearchHit = null;
    for (const state of this.pages.values()) state.searchHost?.empty();
  }

  private closeSelectionPalette(): void {
    this.stopSelectionPalettePosition();
    this.selectionPalette?.remove();
    this.selectionPalette = null;
    this.selection = null;
    if (this.mobileRuntime) this.containerEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
    else this.containerEl.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
  }

  private closeEditor(): void {
    if (this.mobileRuntime) {
      const active = this.containerEl.ownerDocument.activeElement;
      if (active instanceof HTMLElement && this.editor?.contains(active)) active.blur();
    }
    this.editor?.remove();
    this.editor = null;
    if (this.inspector?.classList.contains("is-open")) this.refreshInspector();
  }

  private placePageNote(event: MouseEvent, state: PageState): void {
    if (!this.bundle || !state.stage) return;
    const bounds = state.stage.getBoundingClientRect();
    const markerWidth = 0.034;
    const markerHeight = markerWidth * (bounds.width / Math.max(1, bounds.height));
    const x = clamp((event.clientX - bounds.left) / bounds.width - markerWidth / 2, 0, 1 - markerWidth);
    const y = clamp((event.clientY - bounds.top) / bounds.height - markerHeight / 2, 0, 1 - markerHeight);
    const colour = resolveAnnotationColour(this.bundle.annotationColour, this.vaultAnnotationColour);
    const annotation = newPageNote(state.pageNumber, x, y, colour);
    this.rememberAnnotationColour(colour);
    annotation.rects[0].height = markerHeight;
    this.index.put(annotation);
    this.bundle.repository.queue({ op: "put", annotation });
    this.renderMarks(state.pageNumber);
    this.refreshInspector();
    this.togglePageNotePlacement();
    const mark = state.markHost?.querySelector<HTMLElement>(`[data-annotation-id="${annotation.id}"]`);
    if (mark) this.openEditor(annotation, mark);
  }

  async importLegacyAnnotations(force = true, expectedGeneration = this.documentGeneration): Promise<number> {
    if (!this.bundle || !this.file || !this.pdfDocument) return 0;
    if (expectedGeneration !== this.documentGeneration) return 0;
    const bundle = this.bundle;
    const file = this.file;
    const pdfDocument = this.pdfDocument;
    const index = this.index;
    const markerPath = `${bundle.folder}/legacy-import-v2.json`;
    if (!force && await this.app.vault.adapter.exists(markerPath)) return 0;
    if (expectedGeneration !== this.documentGeneration) return 0;
    const records = await loadLegacyAnnotations(this.app.vault, bundle.hash, file.path);
    if (expectedGeneration !== this.documentGeneration) return 0;
    const quoteRecords = await this.loadQuoteSidecars(file, expectedGeneration);
    if (expectedGeneration !== this.documentGeneration) return 0;
    let imported = 0;
    const affectedPages = new Set<number>();
    for (const record of records) {
      if (expectedGeneration !== this.documentGeneration) return imported;
      let annotation: PdfAnnotation | null = null;
      try { annotation = await this.convertLegacyAnnotation(record, pdfDocument); } catch { /* malformed legacy geometry is skipped independently */ }
      if (expectedGeneration !== this.documentGeneration) return imported;
      if (!annotation || index.get(annotation.id)) continue;
      index.put(annotation);
      bundle.repository.queue({ op: "put", annotation });
      affectedPages.add(annotation.page);
      imported++;
      if (imported % 50 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    if (quoteRecords.length) {
      const quoteIndex = await this.buildQuoteDocumentIndex(pdfDocument, expectedGeneration);
      if (expectedGeneration !== this.documentGeneration) return imported;
      const seen = new Set(index.all().map(item => `${item.page}\u0000${this.normalizeQuote(item.quote)}`));
      for (const record of quoteRecords) {
        if (expectedGeneration !== this.documentGeneration) return imported;
        const anchors = this.anchorQuoteRecord(quoteIndex, record);
        for (let anchorIndex = 0; anchorIndex < anchors.length; anchorIndex++) {
          const anchor = anchors[anchorIndex];
          const quote = record.exact.replace(/\s+/g, " ").trim();
          const duplicateKey = `${anchor.page}\u0000${this.normalizeQuote(quote)}`;
          if (seen.has(duplicateKey)) continue;
          seen.add(duplicateKey);
          const id = `legacy-quote-${this.stableKey(JSON.stringify([quote, anchor.page, anchorIndex]))}`;
          if (index.get(id)) continue;
          const annotation: PdfAnnotation = {
            id,
            kind: "text",
            page: anchor.page,
            rects: anchor.rects,
            quote,
            note: record.note ?? "",
            tags: record.tags,
            color: MARK_COLORS[0],
            style: "highlight",
            createdAt: record.createdAt,
            updatedAt: record.createdAt,
          };
          index.put(annotation);
          bundle.repository.queue({ op: "put", annotation });
          affectedPages.add(annotation.page);
          imported++;
        }
        if (imported > 0 && imported % 50 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      }
    }
    if (imported) await bundle.repository.checkpoint(index);
    if (expectedGeneration !== this.documentGeneration) return imported;
    await this.app.vault.adapter.write(markerPath, JSON.stringify({ imported, at: new Date().toISOString() }, null, 2));
    for (const page of affectedPages) this.renderMarks(page);
    this.refreshInspector();
    if (force) new Notice(imported ? `Imported ${imported} legacy annotation${imported === 1 ? "" : "s"}.` : "No new legacy annotations found.");
    return imported;
  }

  private async convertLegacyAnnotation(record: LegacyAnnotationRecord, pdfDocument: PDFDocumentProxy): Promise<PdfAnnotation | null> {
    const zeroBasedPage = Number(record.page);
    if (!Number.isFinite(zeroBasedPage)) return null;
    const page = clamp(Math.trunc(zeroBasedPage) + 1, 1, pdfDocument.numPages);
    const style = this.legacyStyle(record.style);
    const color = typeof record.color === "string" && record.color.trim() ? record.color : MARK_COLORS[0];
    const createdAt = record.created && Number.isFinite(Date.parse(record.created)) ? Date.parse(record.created) : Date.now();
    const id = `legacy-${record.id ?? this.legacyRecordKey(record)}`;
    const note = [record.note, record.noteContentCJK].filter(Boolean).join("\n\n");
    const tags = Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === "string") : [];
    if (record.type === "tag" || Number.isFinite(record.tagX) || Number.isFinite(record.tagY)) {
      const x = clamp((Number(record.tagX) || 0) / 100, 0, 0.966);
      const y = clamp((Number(record.tagY) || 0) / 100, 0, 0.966);
      return {
        id, kind: "page-note", page, rects: [{ x, y, width: 0.034, height: 0.034 }],
        quote: "Page note", note, tags, color, style: "comment", createdAt, updatedAt: createdAt,
      };
    }
    const pdfPage = await pdfDocument.getPage(page);
    const viewport = pdfPage.getViewport({ scale: 1 });
    const rects: NormalizedRect[] = [];
    for (const source of record.rects ?? []) {
      const values = [source.x1, source.y1, source.x2, source.y2].map(value => finiteNumber(value, Number.NaN));
      if (values.some(value => !Number.isFinite(value))) continue;
      const converted = rectangleValues(viewport.convertToViewportRectangle(values) as unknown);
      if (!converted) continue;
      const left = Math.min(converted[0], converted[2]);
      const right = Math.max(converted[0], converted[2]);
      const top = Math.min(converted[1], converted[3]);
      const bottom = Math.max(converted[1], converted[3]);
      if (right <= left || bottom <= top) continue;
      rects.push({
        x: clamp(left / viewport.width, 0, 1),
        y: clamp(top / viewport.height, 0, 1),
        width: clamp((right - left) / viewport.width, 0, 1),
        height: clamp((bottom - top) / viewport.height, 0, 1),
      });
    }
    if (!rects.length) return null;
    return {
      id, kind: "text", page, rects, quote: record.text?.trim() || "Imported highlight",
      note, tags, color, style, createdAt, updatedAt: createdAt,
    };
  }

  private legacyStyle(value: string | undefined): MarkStyle {
    if (value === "underline" || value === "strike" || value === "box" || value === "comment") return value;
    if (value === "dashed" || value === "dashed-underline") return "dashed";
    if (value === "dotted" || value === "dotted-underline") return "dotted";
    return "highlight";
  }

  private legacyRecordKey(record: LegacyAnnotationRecord): string {
    return this.stableKey(JSON.stringify([record.page, record.text, record.rects, record.tagX, record.tagY]));
  }

  private stableKey(input: string): string {
    let hash = 2166136261;
    for (let index = 0; index < input.length; index++) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  private normalizeQuote(value: string): string {
    return value.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  }

  private async loadQuoteSidecars(file: TFile, expectedGeneration: number): Promise<QuoteAnnotationRecord[]> {
    const targetName = file.name.normalize("NFC").toLowerCase();
    const folder = this.legacyAnnotationFolder.trim().replace(/^\/+|\/+$/g, "");
    const prefix = folder ? `${folder}/`.toLowerCase() : "";
    const records: QuoteAnnotationRecord[] = [];
    for (const note of this.app.vault.getMarkdownFiles()) {
      if (expectedGeneration !== this.documentGeneration) return records;
      if (prefix && !note.path.toLowerCase().startsWith(prefix)) continue;
      const frontmatter = this.app.metadataCache.getFileCache(note)?.frontmatter;
      const cachedTarget: unknown = frontmatter?.["annotation-target"] as unknown;
      const target = firstUnknown(cachedTarget);
      if (target !== undefined) {
        const targetText = typeof target === "string" || typeof target === "number" ? String(target) : "";
        if (comparableFileName(targetText) !== targetName) continue;
      }
      const markdown = await this.app.vault.read(note);
      if (expectedGeneration !== this.documentGeneration) return records;
      if (comparableFileName(annotationTarget(markdown)) !== targetName) continue;
      records.push(...quoteAnnotations(markdown));
      if (records.length % 50 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    return records;
  }

  private async buildQuoteDocumentIndex(pdfDocument: PDFDocumentProxy, expectedGeneration: number): Promise<QuoteDocumentIndex> {
    let text = "";
    const pages: QuotePageIndex[] = [];
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
      if (expectedGeneration !== this.documentGeneration) return { text, pages };
      if (pageNumber > 1) text += "\f";
      const start = text.length;
      const page = await pdfDocument.getPage(pageNumber);
      if (expectedGeneration !== this.documentGeneration) return { text, pages };
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      if (expectedGeneration !== this.documentGeneration) return { text, pages };
      const spans: QuoteTextSpan[] = [];
      let hasText = false;
      for (const raw of content.items) {
        if (!isPdfTextItem(raw)) continue;
        const item = raw;
        const value = this.normalizeQuote(item.str ?? "");
        if (!value) continue;
        if (hasText) text += " ";
        hasText = true;
        const itemStart = text.length;
        text += value;
        const transform: unknown[] = item.transform;
        const x = finiteNumber(transform[4]);
        const y = finiteNumber(transform[5]);
        const width = Math.max(finiteNumber(item.width), 1);
        const height = Math.max(finiteNumber(item.height, Math.hypot(finiteNumber(transform[2]), finiteNumber(transform[3]))), 1);
        const converted = rectangleValues(viewport.convertToViewportRectangle([x, y, x + width, y + height]));
        if (!converted) continue;
        const left = Math.min(converted[0], converted[2]);
        const right = Math.max(converted[0], converted[2]);
        const top = Math.min(converted[1], converted[3]);
        const bottom = Math.max(converted[1], converted[3]);
        spans.push({
          start: itemStart,
          end: text.length,
          rect: {
            x: clamp(left / viewport.width, 0, 1),
            y: clamp(top / viewport.height, 0, 1),
            width: clamp((right - left) / viewport.width, 0, 1),
            height: clamp((bottom - top) / viewport.height, 0, 1),
          },
        });
      }
      pages.push({ page: pageNumber, start, end: text.length, spans });
      if (pageNumber % 5 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    return { text, pages };
  }

  private anchorQuoteRecord(index: QuoteDocumentIndex, record: QuoteAnnotationRecord): Array<{ page: number; rects: NormalizedRect[] }> {
    const exact = this.normalizeQuote(record.exact);
    if (!exact) return [];
    const prefix = record.prefix ? this.normalizeQuote(record.prefix) : "";
    const suffix = record.suffix ? this.normalizeQuote(record.suffix) : "";
    const candidates: Array<{ page: number; rects: NormalizedRect[]; context: boolean }> = [];
    let from = 0;
    while (candidates.length < 500) {
      const matchStart = index.text.indexOf(exact, from);
      if (matchStart < 0) break;
      const matchEnd = matchStart + exact.length;
      const page = this.pageAtOffset(index.pages, matchStart);
      if (page && matchEnd <= page.end) {
        const rects = page.spans.filter(span => span.end > matchStart && span.start < matchEnd).map(span => {
          const overlapStart = Math.max(span.start, matchStart);
          const overlapEnd = Math.min(span.end, matchEnd);
          const length = Math.max(1, span.end - span.start);
          const startRatio = (overlapStart - span.start) / length;
          const widthRatio = (overlapEnd - overlapStart) / length;
          return { ...span.rect, x: span.rect.x + span.rect.width * startRatio, width: span.rect.width * widthRatio };
        }).filter(rect => rect.width > 0 && rect.height > 0);
        const before = index.text.slice(Math.max(page.start, matchStart - prefix.length), matchStart);
        const after = index.text.slice(matchEnd, Math.min(page.end, matchEnd + suffix.length));
        if (rects.length) candidates.push({ page: page.page, rects, context: (!prefix || before.endsWith(prefix)) && (!suffix || after.startsWith(suffix)) });
      }
      from = matchStart + Math.max(1, exact.length);
    }
    const contextual = candidates.filter(candidate => candidate.context);
    return (contextual.length ? contextual : candidates).map(({ page, rects }) => ({ page, rects }));
  }

  private pageAtOffset(pages: QuotePageIndex[], offset: number): QuotePageIndex | null {
    let low = 0;
    let high = pages.length - 1;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const page = pages[middle];
      if (offset < page.start) high = middle - 1;
      else if (offset >= page.end) low = middle + 1;
      else return page;
    }
    return null;
  }

  private async teardownDocument(invalidate = true): Promise<void> {
    if (invalidate) this.documentGeneration++;
    this.readerReady = false;
    this.desktopZoom?.dispose();
    this.desktopZoom = null;
    this.mobileZoom?.dispose();
    this.mobileZoom = null;
    this.mobilePinchSuppressUntil = 0;
    this.observer?.disconnect();
    this.observer = null;
    this.pendingPageMounts.length = 0;
    this.queuedPageMounts.clear();
    window.cancelAnimationFrame(this.currentPageRaf);
    window.cancelAnimationFrame(this.inspectorRaf);
    window.cancelAnimationFrame(this.outlineRenderRaf);
    window.cancelAnimationFrame(this.outlineFocusRaf);
    window.clearTimeout(this.scrollIdleTimer);
    window.clearTimeout(this.pagePreviewTimer);
    window.clearTimeout(this.pageDetailTimer);
    window.clearTimeout(this.selectionChangeTimer);
    window.clearTimeout(this.mobileResizeTimer);
    window.clearTimeout(this.mobileKeyboardProbeTimer);
    window.clearTimeout(this.outlineFilterTimer);
    this.cancelMobileLongPress();
    this.scrollIdleTimer = 0;
    this.pagePreviewTimer = 0;
    this.pagePreviewReadyAt = 0;
    this.pageDetailTimer = 0;
    this.selectionChangeTimer = 0;
    this.mobileResizeTimer = 0;
    this.mobileKeyboardProbeTimer = 0;
    this.outlineFilterTimer = 0;
    this.outlineRenderRaf = 0;
    this.outlineFocusRaf = 0;
    this.activeOutlineId = null;
    this.outlineItemById.clear();
    this.outlineValidationTasks.clear();
    this.mobileKeyboardProbeCount = 0;
    this.mobilePanelHeight = 0;
    this.pageDetailReadyAt = 0;
    this.isScrolling = false;
    this.fastScrolling = false;
    this.scrollVelocity = 0;
    this.instantJumpPending = false;
    this.previewRenderMs = INITIAL_PREVIEW_RENDER_MS;
    this.detailRenderMs = INITIAL_DETAIL_RENDER_MS;
    this.mobileSuspended = false;
    for (const state of this.pages.values()) {
      state.wanted = false;
      state.mounted = false;
      state.renderTask?.cancel?.();
      state.textTask?.cancel?.();
      state.renderTask = undefined;
      state.textTask = undefined;
      try { state.page?.cleanup?.(); } catch { /* page resources may already be released */ }
      state.page = undefined;
      state.renderGeneration++;
      state.textGeneration++;
      state.markGeneration++;
      if (state.markFrame) window.cancelAnimationFrame(state.markFrame);
      if (state.unmountTimer) window.clearTimeout(state.unmountTimer);
      if (state.textTimer) window.clearTimeout(state.textTimer);
      this.releasePageLayers(state);
    }
    this.pages.clear();
    this.mountedPages.clear();
    this.wantedPages.clear();
    this.clearPageCanvasCache();
    this.pageNotePlacement = false;
    this.pageNoteButton = null;
    this.outlineButton = null;
    this.themeButton = null;
    this.toolbarActionsEl = null;
    this.toolbarToggleButton = null;
    this.outlineEntries = [];
    this.pageTextCache.clear();
    this.pageTextCacheChars = 0;
    this.pageTextCacheSpans = 0;
    this.inspectorCache = [];
    this.inspectorCacheRevision = -1;
    this.inspectorCacheKey = "";
    this.closeSelectionPalette();
    this.finishExtension();
    this.closeEditor();
    if (this.bundle) {
      try {
        // Journal writes are incremental and bounded. A full snapshot can be
        // hundreds of megabytes for extreme annotation sets, so closing or
        // switching a PDF must never synchronously rebuild it.
        await Promise.all([this.bundle.repository.flushJournal(), this.bundle.flushAnnotationColour()]);
      } catch (error) {
        console.error("Lumen could not flush annotations while closing the PDF", error);
        new Notice("Lumen could not flush recent annotation changes.", 8000);
      }
    }
    try { await this.pdfDocument?.destroy?.(); } catch { /* already gone */ }
    try { await Promise.resolve(this.pdfWorker?.destroy?.()); } catch { /* already gone */ }
    this.workerPort?.terminate();
    this.pdfDocument = null;
    this.pdfPageLabels = null;
    this.pdfWorker = null;
    this.workerPort = null;
    this.bundle = null;
    this.documentHash = null;
    this.index = new AnnotationIndex();
    this.contentEl.empty();
  }
}
