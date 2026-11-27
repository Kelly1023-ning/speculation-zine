"use client";
import {
  LeafThrough,
  defaultPageLabel
} from "./chunk-MJSK3A5O.js";

// src/react.tsx
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { jsx } from "react/jsx-runtime";
var LeafThrough2 = forwardRef(function LeafThrough3({ className, style, ...options }, ref) {
  const element = useRef(null);
  const instance = useRef(null);
  const latest = useRef(options);
  latest.current = options;
  const callbacks = useRef({
    onPageChange: (detail) => latest.current.onPageChange?.(detail),
    onReady: () => latest.current.onReady?.(),
    onPageLoad: (page) => latest.current.onPageLoad?.(page),
    onError: (error, page) => {
      const handler = latest.current.onError;
      if (handler) handler(error, page);
      else console.warn("[leafthrough]", error);
    },
    formatPageLabel: (detail) => latest.current.formatPageLabel?.(detail) ?? defaultPageLabel(detail)
  }).current;
  useEffect(() => {
    const magazine = new LeafThrough(element.current, { ...latest.current, ...callbacks });
    instance.current = magazine;
    return () => {
      magazine.dispose();
      instance.current = null;
    };
  }, []);
  useEffect(() => {
    instance.current?.setOptions({ ...options, ...callbacks });
  });
  useImperativeHandle(
    ref,
    () => ({
      next: () => instance.current?.next() ?? false,
      prev: () => instance.current?.prev() ?? false,
      goTo: (page, goToOptions) => instance.current?.goTo(page, goToOptions),
      get page() {
        return instance.current?.page ?? options.startPage ?? 0;
      },
      get pageCount() {
        return options.pages.length;
      },
      get instance() {
        return instance.current;
      }
    }),
    [options.pages.length, options.startPage]
  );
  return /* @__PURE__ */ jsx("div", { ref: element, className, style });
});
export {
  LeafThrough2 as LeafThrough
};
//# sourceMappingURL=react.js.map