import type { ThemeConfig } from "antd";

export const voiceLabelTheme: ThemeConfig = {
  token: {
    colorPrimary: "#0891B2",
    colorSuccess: "#16A34A",
    colorWarning: "#D97706",
    colorError: "#DC2626",
    colorInfo: "#0891B2",
    colorBgLayout: "#F4F8FA",
    colorBgContainer: "#FFFFFF",
    colorBorder: "#DDE6EC",
    colorText: "#0F172A",
    colorTextSecondary: "#475569",
    borderRadius: 8,
    borderRadiusSM: 6,
    fontFamily: '"Noto Sans", "Segoe UI", system-ui, -apple-system, sans-serif',
    fontSize: 14,
    controlHeight: 32,
    controlHeightSM: 26,
    controlHeightLG: 38,
  },
  components: {
    Layout: {
      siderBg: "#FFFFFF",
      headerBg: "#FFFFFF",
      bodyBg: "#F4F8FA",
    },
    Menu: {
      itemSelectedBg: "#ECFEFF",
      itemSelectedColor: "#0E7490",
    },
    Button: {
      fontWeight: 500,
      primaryShadow: "none",
      defaultShadow: "none",
      dangerShadow: "none",
    },
    Card: {
      paddingLG: 16,
      headerFontSizeSM: 14,
    },
    Table: {
      headerBg: "#F8FAFC",
      cellPaddingBlockSM: 8,
    },
  },
};
