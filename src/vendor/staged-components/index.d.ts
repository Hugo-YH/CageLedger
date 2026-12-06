import type { FC, ForwardedRef, PropsWithChildren, ReactElement } from "react";

type StageResult = ReactElement | null | (() => StageResult);

export declare function staged<Props = object>(render: (props: PropsWithChildren<Props>) => StageResult): FC<Props>;
export declare function staged<Props = object, Instance = unknown>(
  render: (props: PropsWithChildren<Props>, ref: ForwardedRef<Instance>) => StageResult,
): (props: PropsWithChildren<Props>, ref: ForwardedRef<Instance>) => ReactElement | null;
