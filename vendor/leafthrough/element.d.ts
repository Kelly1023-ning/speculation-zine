import { LeafThrough, type GoToOptions } from './LeafThrough.js';
import type { LeafThroughOptions, Layout, PageChangeDetail, PageSource } from './options.js';
export type * from './options.js';
declare const BaseElement: typeof HTMLElement;
/**
 * `<leaf-through>`: works anywhere HTML does, including Angular, Solid and Lit.
 *
 * Pages come from the `pages` property, a `pages` attribute (JSON array or comma-separated
 * URLs), or the element's `<img>` children: their `alt` describes the page, and a
 * `<figcaption>` next to one in a `<figure>` gives the page's text. Everything else can be
 * set through the `options` property or the attributes `start-page`, `layout`,
 * `spread-query`, `page-aspect`, `loop`, `bleed`, `label`, `keyboard`, `preload` and `plain`.
 *
 * Events (all bubble): `pagechange` (detail: PageChangeDetail), `ready`, `pageload`
 * (detail: `{ page }`), and `pageerror`
 * (detail: `{ error, page }`). It isn't called `error`, which on the DOM means a script
 * error and reaches `window`, where error trackers listen.
 *
 * ```html
 * <leaf-through style="height: 80vh" layout="auto">
 *   <img src="/pages/01.jpg" alt="Cover: a lighthouse at dusk" />
 *   <figure>
 *     <img src="/pages/02.jpg" alt="" />
 *     <figcaption>Contents. Page 3: The keeper's year…</figcaption>
 *   </figure>
 * </leaf-through>
 * ```
 */
export interface LeafThroughElementEventMap extends HTMLElementEventMap {
    pagechange: CustomEvent<PageChangeDetail>;
    ready: CustomEvent<void>;
    pageload: CustomEvent<{
        page: number;
    }>;
    pageerror: CustomEvent<{
        error: unknown;
        page?: number;
    }>;
}
export declare class LeafThroughElement extends BaseElement {
    static observedAttributes: string[];
    private magazine;
    private extra;
    private explicitPages;
    private readonly mount;
    private childObserver;
    constructor();
    /** The pages, in reading order. */
    get pages(): PageSource[];
    set pages(pages: PageSource[]);
    /** Any other options, merged over the attributes. */
    get options(): Partial<LeafThroughOptions>;
    set options(options: Partial<LeafThroughOptions>);
    get page(): number;
    get pageCount(): number;
    get layout(): Layout | undefined;
    /** The underlying instance, once connected. */
    get instance(): LeafThrough | null;
    next(): boolean;
    prev(): boolean;
    goTo(page: number, options?: GoToOptions): void;
    addEventListener<K extends keyof LeafThroughElementEventMap>(type: K, listener: (this: LeafThroughElement, event: LeafThroughElementEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
    removeEventListener<K extends keyof LeafThroughElementEventMap>(type: K, listener: (this: LeafThroughElement, event: LeafThroughElementEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
    connectedCallback(): void;
    disconnectedCallback(): void;
    attributeChangedCallback(): void;
    private pagesFromMarkup;
    private optionsFromAttributes;
    private sync;
}
/** Registers the element (as `leaf-through` unless you pick another tag). */
export declare function defineLeafThrough(tagName?: string): void;
declare global {
    interface HTMLElementTagNameMap {
        'leaf-through': LeafThroughElement;
    }
}
