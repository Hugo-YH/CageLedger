import { StyleProvider } from "@ant-design/cssinjs";
import { useState, type PropsWithChildren } from "react";

// Keep the real Ant DOM and accessible names in interaction tests without
// making jsdom reparse a full theme on every role lookup. Tests of generated
// CSS (including hidden retained portals) must use an attached container.
export function IsolatedAntStyles({ children }: PropsWithChildren) {
  const [container] = useState(() => document.createElement("div"));
  return <StyleProvider container={container}>{children}</StyleProvider>;
}
