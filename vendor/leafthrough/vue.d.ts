import { type PropType } from 'vue';
import type { LeafThroughOptions, InteractionOptions, LightingOptions, MotionOptions, PageChangeDetail, PageSource, PaperOptions } from './options.js';
export type * from './options.js';
/**
 * Vue 3 component. Give it a size with a class or style; without a height it takes its
 * height from its width. Exposes `next()`, `prev()`, `goTo()` and `instance` via a template ref.
 *
 * ```vue
 * <LeafThrough :pages="pages" style="height: 80vh" @pagechange="(d) => (page = d.page)" />
 * ```
 */
export declare const LeafThrough: import("vue").DefineComponent<import("vue").ExtractPropTypes<{
    pages: {
        type: PropType<PageSource[]>;
        required: true;
    };
    startPage: NumberConstructor;
    layout: PropType<LeafThroughOptions['layout']>;
    spreadQuery: StringConstructor;
    pageAspect: NumberConstructor;
    loop: {
        type: BooleanConstructor;
        default: undefined;
    };
    bleed: {
        type: BooleanConstructor;
        default: undefined;
    };
    paper: PropType<PaperOptions>;
    lighting: PropType<LightingOptions>;
    motion: PropType<MotionOptions>;
    interaction: PropType<InteractionOptions>;
    maxPixelRatio: NumberConstructor;
    preload: NumberConstructor;
    plain: {
        type: BooleanConstructor;
        default: undefined;
    };
    label: StringConstructor;
    formatPageLabel: PropType<LeafThroughOptions['formatPageLabel']>;
}>, () => import("vue").VNode<import("vue").RendererNode, import("vue").RendererElement, {
    [key: string]: any;
}>, {}, {}, {}, import("vue").ComponentOptionsMixin, import("vue").ComponentOptionsMixin, {
    pagechange: (_detail: PageChangeDetail) => true;
    ready: () => true;
    pageload: (_page: number) => true;
    error: (_error: unknown, _page?: number) => true;
}, string, import("vue").PublicProps, Readonly<import("vue").ExtractPropTypes<{
    pages: {
        type: PropType<PageSource[]>;
        required: true;
    };
    startPage: NumberConstructor;
    layout: PropType<LeafThroughOptions['layout']>;
    spreadQuery: StringConstructor;
    pageAspect: NumberConstructor;
    loop: {
        type: BooleanConstructor;
        default: undefined;
    };
    bleed: {
        type: BooleanConstructor;
        default: undefined;
    };
    paper: PropType<PaperOptions>;
    lighting: PropType<LightingOptions>;
    motion: PropType<MotionOptions>;
    interaction: PropType<InteractionOptions>;
    maxPixelRatio: NumberConstructor;
    preload: NumberConstructor;
    plain: {
        type: BooleanConstructor;
        default: undefined;
    };
    label: StringConstructor;
    formatPageLabel: PropType<LeafThroughOptions['formatPageLabel']>;
}>> & Readonly<{
    onError?: ((_error: unknown, _page?: number | undefined) => any) | undefined;
    onPagechange?: ((_detail: PageChangeDetail) => any) | undefined;
    onPageload?: ((_page: number) => any) | undefined;
    onReady?: (() => any) | undefined;
}>, {
    loop: boolean;
    bleed: boolean;
    plain: boolean;
}, {}, {}, {}, string, import("vue").ComponentProvideOptions, true, {}, any>;
export default LeafThrough;
