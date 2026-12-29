import { theme } from "antd";

/** Shared by ConfigProvider and the static CSS generator. No page-owned palette. */
export const visualSystem = {
  mobileBreakpoint: 768,
  mobileControlHeight: 40,
  mobileActionHeight: 44,
  mobileInputFontSize: 16,
  siderBackground: "#001529",
  formMaxWidth: 1200,
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", "PingFang SC", "Microsoft YaHei", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
};

/** Ant preset categories and semantic status colors shared by every business page. */
export const tagColors = {
  status: {
    default: "default",
    processing: "processing",
    success: "success",
    warning: "warning",
    error: "error",
  },
  feeType: { feeding: "green", technical_service: "magenta" },
  husbandryArea: { breeding: "blue", experiment: "orange", bioisland: "green" },
  document: { statement: "blue", reimbursement: "green" },
  workflow: {
    statement_generated: "gold",
    statement_sent: "blue",
    statement_archived: "green",
    statement_locked: "purple",
    statement_signed_returned: "default",
    submitted_to_finance: "default",
  },
  claim: {
    pending_submission: "warning",
    reimbursing: "processing",
    completed: "success",
    void: "default",
  },
  intakeReview: {
    same: "success",
    different: "error",
    missing: "warning",
    supplement: "processing",
    unknown: "default",
    calculated: "cyan",
    retained: "default",
  },
};

/** @param {"light" | "dark"} mode @param {{ mobile?: boolean, motion?: boolean }} options
 * @returns {import("antd").ThemeConfig} */
export function createTheme(mode, { mobile = false, motion = true } = {}) {
  const dark = mode === "dark";
  const algorithm = dark ? theme.darkAlgorithm : theme.defaultAlgorithm;
  const palette = theme.getDesignToken({ algorithm });
  const primaryControl = dark ? palette.blue6 : palette.blue7;
  // Recompute typography aliases with the mobile font seed: fontHeight, lineHeight
  // and vertical padding must change together to preserve the 40px control height.
  const inputFontSize = mobile ? visualSystem.mobileInputFontSize : 14;
  const inputTypography = mobile ? { algorithm: true, fontSize: inputFontSize, lineHeight: 1.5 } : {};
  return {
    algorithm,
    token: {
      colorPrimary: "#1677ff",
      fontFamily: visualSystem.fontFamily,
      fontSize: 14,
      fontSizeSM: 12,
      lineHeightSM: 20 / 12,
      fontSizeLG: 16,
      lineHeightLG: 24 / 16,
      fontSizeHeading2: 24,
      lineHeightHeading2: 32 / 24,
      fontSizeHeading4: 16,
      lineHeightHeading4: 24 / 16,
      fontWeightStrong: 600,
      lineHeight: 22 / 14,
      borderRadius: 6,
      borderRadiusLG: 8,
      controlHeight: mobile ? visualSystem.mobileControlHeight : 32,
      controlHeightSM: 24,
      controlHeightLG: 40,
      // Normal supporting text must remain readable on both container and layout surfaces.
      colorTextDescription: palette.colorTextSecondary,
      colorTextTertiary: palette.colorTextSecondary,
      colorLink: dark ? palette.blue8 : palette.blue7,
      colorLinkHover: dark ? palette.blue9 : palette.blue8,
      colorLinkActive: dark ? palette.blue7 : palette.blue9,
      motion,
    },
    components: {
      Button: {
        ...(mobile
          ? { controlHeight: visualSystem.mobileActionHeight, controlHeightSM: visualSystem.mobileActionHeight }
          : {}),
        colorPrimary: primaryControl,
        colorPrimaryHover: dark ? palette.blue5 : palette.blue8,
        colorPrimaryActive: dark ? palette.blue4 : palette.blue9,
        colorError: dark ? palette.red8 : palette.red7,
        colorErrorHover: dark ? palette.red9 : palette.red8,
        colorErrorActive: dark ? palette.red7 : palette.red9,
        ...(dark ? { dangerColor: palette.colorBgContainer } : {}),
        fontWeight: 400,
      },
      Tabs: { itemSelectedColor: dark ? palette.blue8 : palette.blue7 },
      Typography: {
        colorSuccess: palette.green8,
        colorWarning: dark ? palette.gold8 : palette.gold9,
        colorError: dark ? palette.red8 : palette.red7,
      },
      ...(!mobile && {
        Table: {
          cellPaddingBlockMD: 8,
          cellPaddingInlineMD: 12,
          cellPaddingBlockSM: 6,
          cellPaddingInlineSM: 8,
          rowHoverBg: palette.colorPrimaryBg,
          headerBorderRadius: 8,
        },
        Breadcrumb: { itemColor: palette.colorTextSecondary, lastItemColor: palette.colorText },
      }),
      Menu: {
        itemHeight: 40,
        itemBorderRadius: 6,
        darkItemSelectedBg: primaryControl,
        darkItemSelectedColor: palette.colorTextLightSolid,
      },
      Tag: {
        ...(dark ? { purple7: palette.purple8 } : {}),
        colorSuccess: palette.green8,
        colorSuccessBg: palette.colorSuccessBg,
        colorWarning: dark ? palette.gold8 : palette.gold9,
        colorWarningBg: palette.colorWarningBg,
        colorError: dark ? palette.red8 : palette.red7,
        colorErrorBg: palette.colorErrorBg,
        colorInfo: dark ? palette.blue8 : palette.blue7,
        colorInfoBg: palette.colorInfoBg,
        ...(!dark
          ? {
              green7: palette.green8,
              gold7: palette.gold9,
              orange7: palette.orange8,
              cyan7: palette.cyan8,
              lime7: palette.lime9,
              yellow7: palette.yellow10,
            }
          : {}),
      },
      Input: { ...inputTypography, inputFontSize },
      InputNumber: { ...inputTypography, inputFontSize },
      Select: inputTypography,
      DatePicker: { ...inputTypography, inputFontSize },
      Form: { itemMarginBottom: 24 },
    },
  };
}

/** @returns {NonNullable<import('antd').ConfigProviderProps['button']>} */
export function createButtonConfig(mode) {
  const palette = theme.getDesignToken({ algorithm: mode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm });
  return {
    autoInsertSpace: false,
    styles: ({ props }) => {
      if (props.disabled) return {};
      if (props.color === "green" && props.variant === "solid") {
        // Scope the accessible preset shades to solid actions; other green variants
        // keep Ant's native palette and disabled controls keep native styling.
        return {
          root: {
            color: mode === "dark" ? palette.colorBgContainer : palette.colorTextLightSolid,
            "--ant-btn-solid-bg-color": mode === "dark" ? palette.green7 : palette.green8,
            "--ant-btn-solid-bg-color-hover": mode === "dark" ? palette.green8 : palette.green9,
            "--ant-btn-solid-bg-color-active": mode === "dark" ? palette.green6 : palette.green10,
          },
        };
      }
      if (props.variant !== "filled") return {};
      if (props.color === "purple") return { root: { color: mode === "dark" ? palette.purple8 : palette.purple7 } };
      if (props.color === "blue") return { root: { color: palette.blue8 } };
      if (props.color === "orange") return { root: { color: mode === "dark" ? palette.orange8 : palette.orange9 } };
      return {};
    },
  };
}

/** Static surfaces use the same algorithm and seed as ConfigProvider. */
export function resolveTheme(mode) {
  return theme.getDesignToken(createTheme(mode));
}
