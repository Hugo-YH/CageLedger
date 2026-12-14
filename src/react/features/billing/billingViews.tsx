import { lazy, useState, type ComponentType } from "react";
import type { QuantitySheetView as QuantityComponent } from "./QuantitySheetView";
import type { SettlementCandidateList as CandidateComponent } from "./components/SettlementCandidateList";

// A fresh lazy import suspends on first render even if its code is in the HTTP cache.
// Remember only the loaded module. Mounting the view and reading business data remain
// behind the navigation guard. Pin the component type for the lifetime of the form.
function viewWithPreload<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  const Lazy = lazy(load);
  let ready: ComponentType<Props> | undefined;
  let loading: Promise<void> | undefined;

  function View(props: Props) {
    const [Component] = useState(() => ready ?? Lazy);
    return <Component {...props} />;
  }

  View.preload = () => {
    loading ??= load().then(
      (module) => {
        ready = module.default;
      },
      () => {
        // A speculative load must not prevent the regular lazy import from retrying.
        loading = undefined;
      },
    );
    return loading;
  };
  return View;
}

type QuantityProps = Parameters<typeof QuantityComponent>[0];
type CandidateProps = Parameters<typeof CandidateComponent>[0];

export const QuantitySheetView = viewWithPreload<QuantityProps>(() =>
  import("./QuantitySheetView").then((module) => ({ default: module.QuantitySheetView })),
);
export const SettlementCandidateList = viewWithPreload<CandidateProps>(() =>
  import("./components/SettlementCandidateList").then((module) => ({ default: module.SettlementCandidateList })),
);
