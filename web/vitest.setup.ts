// jsdom draws nothing, so it has no animations. The components ask for them
// before they remove a closing menu or slide a tab line; here there are none.
if (typeof Element !== "undefined" && !("getAnimations" in Element.prototype)) {
  Object.defineProperty(Element.prototype, "getAnimations", { configurable: true, writable: true, value: () => [] });
}
