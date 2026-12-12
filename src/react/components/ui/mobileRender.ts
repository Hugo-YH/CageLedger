import { unstableSetRender } from "antd-mobile";
import { createRoot } from "react-dom/client";

// Official antd-mobile v5 bridge for imperative APIs on React 19.
// Remove this compatibility registration when moving to v6.
// https://mobile.ant.design/zh/guide/v5-for-19
unstableSetRender((node, container) => {
  const root = createRoot(container);
  root.render(node);
  return async () => {
    // Owners can retire while React is committing a session change.
    await Promise.resolve();
    root.unmount();
  };
});
