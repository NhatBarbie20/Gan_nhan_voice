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
    fontFamily: '"Noto Sans", "Segoe UI", system-ui, -apple-system, sans-serif',
    fontSize: 13,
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
    Card: {
      paddingLG: 16,
    },
    Table: {
      headerBg: "#F8FAFC",
    },
  },
};
