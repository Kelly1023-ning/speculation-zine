import {
  LeafThrough
} from "./chunk-MJSK3A5O.js";

// src/svelte.ts
function leafThrough(node, options) {
  const { onInit, ...rest } = options;
  const magazine = new LeafThrough(node, rest);
  onInit?.(magazine);
  return {
    update(next) {
      const { onInit: _ignored, ...nextRest } = next;
      magazine.setOptions(nextRest);
    },
    destroy() {
      magazine.dispose();
    }
  };
}
export {
  LeafThrough,
  leafThrough
};
//# sourceMappingURL=svelte.js.map