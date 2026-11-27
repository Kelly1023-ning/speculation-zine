import {
  LeafThrough
} from "./chunk-MJSK3A5O.js";

// src/vue.ts
import { defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
var LeafThrough2 = defineComponent({
  name: "LeafThrough",
  props: {
    pages: { type: Array, required: true },
    startPage: Number,
    layout: String,
    spreadQuery: String,
    pageAspect: Number,
    loop: { type: Boolean, default: void 0 },
    bleed: { type: Boolean, default: void 0 },
    paper: Object,
    lighting: Object,
    motion: Object,
    interaction: Object,
    maxPixelRatio: Number,
    preload: Number,
    plain: { type: Boolean, default: void 0 },
    label: String,
    formatPageLabel: Function
  },
  emits: {
    pagechange: (_detail) => true,
    ready: () => true,
    pageload: (_page) => true,
    error: (_error, _page) => true
  },
  setup(props, { emit, expose }) {
    const element = ref();
    const instance = shallowRef(null);
    const events = {
      onPageChange: (detail) => emit("pagechange", detail),
      onReady: () => emit("ready"),
      onPageLoad: (page) => emit("pageload", page),
      onError: (error, page) => emit("error", error, page)
    };
    const options = () => ({ ...props, ...events });
    onMounted(() => {
      instance.value = new LeafThrough(element.value, options());
    });
    watch(options, (next) => instance.value?.setOptions(next), { deep: true });
    onBeforeUnmount(() => {
      instance.value?.dispose();
      instance.value = null;
    });
    expose({
      next: () => instance.value?.next() ?? false,
      prev: () => instance.value?.prev() ?? false,
      goTo: (page, goToOptions) => instance.value?.goTo(page, goToOptions),
      instance
    });
    return () => h("div", { ref: element });
  }
});
var vue_default = LeafThrough2;
export {
  LeafThrough2 as LeafThrough,
  vue_default as default
};
//# sourceMappingURL=vue.js.map