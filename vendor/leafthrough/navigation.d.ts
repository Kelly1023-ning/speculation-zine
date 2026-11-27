import type { Engine } from './engine.js';
import type { InteractionOptions, Layout, PageChangeDetail } from './options.js';
export declare function pageToPosition(page: number, layout: Layout, count: number): number;
export declare function positionToPage(position: number, layout: Layout): number;
/** The pages showing at an engine position. */
export declare function pagesAt(position: number, layout: Layout, count: number): number[];
export declare function pageDetail(position: number, layout: Layout, count: number): PageChangeDetail;
/** Turns one page every `interval` ms until the engine reaches `target`. */
export declare class Riffle {
    private state;
    get active(): boolean;
    start(target: number, speed: number): void;
    stop(): void;
    step(now: number, engine: Engine): void;
}
export interface KeyboardActions {
    next(): unknown;
    prev(): unknown;
    first(): unknown;
    last(): unknown;
}
/**
 * Arrow keys, PageUp/PageDown and Home/End. With `true` they work while `element` has focus;
 * with `'global'` anywhere on the page, except in text fields.
 */
export declare function bindKeyboard(element: HTMLElement, mode: () => InteractionOptions['keyboard'] | undefined, actions: KeyboardActions, signal: AbortSignal): void;
