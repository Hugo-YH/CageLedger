import { describe, expect, it } from "vitest";
import { theme } from "antd";
import { createButtonConfig, createTheme, resolveTheme, tagColors } from "./visual-system.mjs";

function rgb(color: string, background = [255, 255, 255]): number[] {
  if (color.startsWith("#")) {
    const value =
      color.length === 4
        ? color
            .slice(1)
            .split("")
            .map((c) => c + c)
            .join("")
        : color.slice(1);
    return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
  }
  const values = color.match(/[\d.]+/g)!.map(Number);
  const alpha = values[3] ?? 1;
  return values.slice(0, 3).map((value, index) => value * alpha + background[index] * (1 - alpha));
}

function contrast(foreground: string, background: string) {
  const base = rgb(background);
  function luminance(channels: number[]) {
    return channels
      .map((n) => n / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
      .reduce((sum, n, index) => sum + n * [0.2126, 0.7152, 0.0722][index], 0);
  }
  const values = [luminance(rgb(foreground, base)), luminance(base)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe.each(["light", "dark"] as const)("%s visual system", (mode) => {
  it("keeps body, supporting text and section headings at the shared reading scales", () => {
    const token = resolveTheme(mode);
    for (const [size, leading, expectedSize, expectedHeight] of [
      [token.fontSize, token.lineHeight, 14, 22],
      [token.fontSizeSM, token.lineHeightSM, 12, 20],
      [token.fontSizeLG, token.lineHeightLG, 16, 24],
      [token.fontSizeHeading2, token.lineHeightHeading2, 24, 32],
      [token.fontSizeHeading4, token.lineHeightHeading4, 16, 24],
    ]) {
      expect(size).toBe(expectedSize);
      expect(Number(size) * Number(leading)).toBeCloseTo(Number(expectedHeight));
    }
  });

  it("keeps normal text and primary controls readable in every interaction state", () => {
    const token = resolveTheme(mode);
    const button = createTheme(mode).components!.Button!;
    for (const surface of [token.colorBgContainer, token.colorBgLayout, token.colorBgElevated]) {
      for (const text of [token.colorText, token.colorTextSecondary, token.colorTextDescription, token.colorLink]) {
        expect(contrast(text, surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const color of [button.colorPrimary, button.colorPrimaryHover, button.colorPrimaryActive]) {
      expect(contrast(token.colorTextLightSolid, color!)).toBeGreaterThanOrEqual(4.5);
    }
    for (const color of [button.colorError, button.colorErrorHover, button.colorErrorActive]) {
      expect(contrast(color!, token.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(button.dangerColor ?? token.colorTextLightSolid, color!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses shared motion timing while reduced-motion eliminates it without changing layout", () => {
    const token = resolveTheme(mode);
    const official = theme.getDesignToken();
    for (const key of [
      "motionDurationFast",
      "motionDurationMid",
      "motionDurationSlow",
      "motionEaseOut",
      "motionEaseInOut",
      "motionEaseInOutCirc",
    ] as const) {
      expect(token[key]).toBe(official[key]);
    }
    expect(createTheme(mode, { motion: false }).token?.motion).toBe(false);
    expect(createTheme(mode, { mobile: true }).components?.Button?.controlHeight).toBeGreaterThanOrEqual(44);
  });

  it.each(["purple", "blue", "orange"] as const)(
    "keeps %s filled actions readable and preserves disabled styling",
    (color) => {
      const token = resolveTheme(mode);
      const styles = createButtonConfig(mode).styles;
      if (typeof styles !== "function") throw new Error("Expected semantic button styles");
      const props = { color, variant: "filled" } as const;
      const text = styles({ props })?.root?.color ?? token[`${color}6`];
      for (const background of [token[`${color}1`], token[`${color}2`], token[`${color}3`]]) {
        expect(contrast(String(text), background)).toBeGreaterThanOrEqual(4.5);
      }
      expect(styles({ props: { ...props, disabled: true } })).toEqual({});
      expect(styles({ props: { color, variant: "solid" } })).toEqual({});
    },
  );

  it("keeps green solid actions readable in every state without changing other variants or disabled controls", () => {
    const styles = createButtonConfig(mode).styles;
    if (typeof styles !== "function") throw new Error("Expected semantic button styles");
    const root = styles({ props: { color: "green", variant: "solid" } })?.root;
    const properties = new Map(Object.entries(root ?? {}));
    for (const background of [
      properties.get("--ant-btn-solid-bg-color"),
      properties.get("--ant-btn-solid-bg-color-hover"),
      properties.get("--ant-btn-solid-bg-color-active"),
    ]) {
      expect(contrast(String(root?.color), String(background))).toBeGreaterThanOrEqual(4.5);
    }
    expect(styles({ props: { color: "green", variant: "solid", disabled: true } })).toEqual({});
    expect(styles({ props: { color: "green", variant: "filled" } })).toEqual({});
    expect(styles({ props: { color: "green", variant: "outlined" } })).toEqual({});
  });

  it("keeps semantic status labels readable without relying on color alone", () => {
    const tag = createTheme(mode).components!.Tag!;
    for (const state of ["Success", "Warning", "Error", "Info"] as const) {
      expect(contrast(tag[`color${state}`]!, tag[`color${state}Bg`]!), state).toBeGreaterThanOrEqual(4.5);
    }
    const typography = createTheme(mode).components!.Typography!;
    for (const state of ["Success", "Warning", "Error"] as const) {
      expect(contrast(typography[`color${state}`]!, resolveTheme(mode).colorBgContainer), state).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("keeps fee and document preset labels readable in both themes", () => {
    const token = resolveTheme(mode);
    const tag = createTheme(mode).components!.Tag!;
    for (const preset of ["green", "magenta", "blue", "purple", "orange"] as const) {
      const text = tag[`${preset}7`] ?? token[`${preset}7`];
      expect(contrast(text, token[`${preset}1`]), preset).toBeGreaterThanOrEqual(4.5);
    }
    expect(tagColors.feeType.feeding).toBe("green");
  });
});
