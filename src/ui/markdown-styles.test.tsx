import type { TextStyle } from "nsh";
import { describe, expect, open, test } from "nsh/test";

import {
  frontMatterTableStyles,
  markdownTableClasses,
  markdownTableStyles,
  mergeTextViewClasses,
  mergeTextViewStyles,
  resolveMarkdownTableTypography,
} from "./markdown-styles";

describe("markdown table style tokens", () => {
  test("removes outer frame, vertical lines, gridlines, and grey header bar in standard contrast", () => {
    const classes = markdownTableClasses();
    expect(classes.tableGrid).toBe("border-0");
    expect(classes.tableHead).toBe("bg-transparent");
    expect(classes.tableCell).toBe("border-0");

    const styles = markdownTableStyles({
      bodyFontSize: 14,
      uiFontSize: 13,
      dark: true,
      highContrast: false,
    });
    const grid = styles.tableGrid as TextStyle;
    const row = styles.tableRow as TextStyle;
    const head = styles.tableHead as TextStyle;
    const cell = styles.tableCell as TextStyle;
    const headerCell = styles.tableHeaderCell as TextStyle;
    const table = styles.table as TextStyle;

    expect(grid.borderWidth).toBe(0);
    expect(grid.borderTopWidth).toBe(0);
    expect(grid.borderLeftWidth).toBe(0);
    expect(row.backgroundColor).toBe("transparent");
    expect(row.borderWidth).toBe(0);
    expect(head.backgroundColor).toBe("transparent");
    expect(head.borderWidth).toBe(0);

    // First column aligns flush with body text (`paddingLeft: 0`) with tabular numbers.
    expect(cell.borderWidth).toBe(0);
    expect(cell.borderRightWidth).toBe(0);
    expect(cell.borderBottomWidth).toBe(0);
    expect(cell.paddingLeft).toBe(0);
    expect(cell.paddingRight).toBeGreaterThanOrEqual(14);
    expect(cell.fontVariant).toEqual(["tabular-nums"]);

    // Header uses secondary muted color, medium weight, one step smaller than body.
    expect(headerCell.fontWeight).toBe("500");
    expect(headerCell.fontSize).toBe(12);
    expect(cell.fontSize).toBe(14);
    expect(table.minWidth).toBe(0);
    expect(table.maxWidth).toBe("100%");
  });

  test("follows bodyFontSize without compounding with uiFontSize and restores separators in high contrast", () => {
    const scaled = resolveMarkdownTableTypography({ bodyFontSize: 18, uiFontSize: 13 });
    expect(scaled.bodyPt).toBe(18);
    expect(scaled.headerPt).toBe(16);

    const compensated = resolveMarkdownTableTypography({ bodyFontSize: 14, uiFontSize: 19 });
    expect(compensated.bodyPt * (19 / 13)).toBeCloseTo(14, 1);
    expect(compensated.headerPt * (19 / 13)).toBeCloseTo(12, 1);

    const hc = markdownTableStyles({ highContrast: true });
    expect((hc.tableRow as TextStyle).borderBottomWidth).toBe(1);
    expect((hc.tableHead as TextStyle).borderBottomWidth).toBe(1);
  });

  test("frontmatter table uses cardRadius with continuous corners and no borders in standard contrast", () => {
    const normal = frontMatterTableStyles({ cardRadius: 12, dark: true, highContrast: false });
    expect(normal.container.borderRadius).toBe(12);
    expect(normal.container.borderCurve).toBe("continuous");
    expect(normal.container.overflow).toBe("hidden");
    expect(normal.container.borderWidth).toBe(0);
    expect(normal.row(0).borderTopWidth).toBe(0);
    expect(normal.row(1).borderTopWidth).toBe(0);

    const hc = frontMatterTableStyles({ cardRadius: 20, dark: false, highContrast: true });
    expect(hc.container.borderRadius).toBe(20);
    expect(hc.container.borderWidth).toBe(1);
    expect(hc.row(1).borderTopWidth).toBe(1);
  });

  test("merges part classes and styles cleanly while preserving table defaults", () => {
    const classes = mergeTextViewClasses(markdownTableClasses(), {
      link: "underline",
      tableGrid: "mt-2",
    });
    expect(classes?.tableGrid).toBe("border-0 mt-2");
    expect(classes?.tableHead).toBe("bg-transparent");
    expect(classes?.link).toBe("underline");

    const styles = mergeTextViewStyles(markdownTableStyles({ bodyFontSize: 14 }), {
      root: { fontSize: 16 },
      tableCell: { paddingVertical: 6 },
    });
    expect((styles?.root as TextStyle).fontSize).toBe(16);
    expect((styles?.tableCell as TextStyle).paddingLeft).toBe(0);
    expect((styles?.tableCell as TextStyle).paddingVertical).toBe(6);
    expect((styles?.tableGrid as TextStyle).borderWidth).toBe(0);
  });
});

describe("Markdown table rendering, wide scroll, font scaling, and frontmatter preview", () => {
  test("aligns first column with body text, sizes headers below body, and follows bodyFontSize", async () => {
    const app = await open("./markdown-table.fixture.tsx", {
      width: 960,
      height: 760,
      platform: "linux",
    });
    try {
      await app.waitFor("text:当前批次的 10 项界面整理已同步推进：");
      await app.waitFor("text:模型预设与常用参数快速切换");
      await app.waitFor("text:桌面端整窗共享材质底色与实底圆角内容面板");

      const paraBox = app.layout("text:当前批次的 10 项界面整理已同步推进：");
      const firstHeaderBox = app.layout("text:在做");
      const firstCellBox = app.layout("text:模型预设与常用参数快速切换");
      expect(paraBox).not.toBeNull();
      expect(firstHeaderBox).not.toBeNull();
      expect(firstCellBox).not.toBeNull();
      // First column flush with body paragraph left edge (no extra horizontal indent).
      expect(Math.abs(firstHeaderBox!.x - paraBox!.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(firstCellBox!.x - paraBox!.x)).toBeLessThanOrEqual(2);

      // Header text is smaller than body cell text.
      const baseHeader = app.spanStyle("text:在做");
      const baseCell = app.spanStyle("text:模型预设与常用参数快速切换");
      expect(baseHeader.fontSize).toBeLessThan(baseCell.fontSize);

      // Switching bodyFontSize to 18pt updates both table body and header text sizes.
      await app.press("Body 18pt");
      await app.waitUntil(() => app.spanStyle("text:模型预设与常用参数快速切换").fontSize > baseCell.fontSize);
      const enlargedHeader = app.spanStyle("text:在做");
      const enlargedCell = app.spanStyle("text:模型预设与常用参数快速切换");
      expect(enlargedCell.fontSize).toBeGreaterThan(baseCell.fontSize);
      expect(enlargedHeader.fontSize).toBeGreaterThan(baseHeader.fontSize);
      expect(enlargedHeader.fontSize).toBeLessThan(enlargedCell.fontSize);

      // Frontmatter preview table renders without borders and with card-matched rounded corners.
      await app.press("Mode Preview");
      await app.waitFor("id:markdown-frontmatter-table");
      await app.waitFor("text:设计走查清单");
      const fmStyle = app.viewStyle("id:markdown-frontmatter-table");
      expect(fmStyle).not.toBeNull();
      expect(fmStyle!.borderWidths ?? null).toBeNull();
      expect(fmStyle!.cornerRadii).toEqual([12, 12, 12, 12]);
    } finally {
      app.dispose();
    }
  }, 30_000);

  test("contains wide 8-column table within 600px narrow viewport without squishing columns", async () => {
    const app = await open("./markdown-table.fixture.tsx", {
      width: 600,
      height: 760,
      platform: "linux",
    });
    try {
      await app.waitFor("Mode Wide");
      await app.press("Mode Wide");
      await app.waitFor("text:服务模块");
      await app.waitFor("text:会话调度");

      const colBox = app.layout("id:wide-column");
      const tableBox = app.layout("id:wide-table-view");
      expect(colBox).not.toBeNull();
      expect(tableBox).not.toBeNull();
      // Wide table never pushes the reading column past the 600px viewport.
      expect(colBox!.x + colBox!.width).toBeLessThanOrEqual(602);
      expect(tableBox!.x + tableBox!.width).toBeLessThanOrEqual(colBox!.x + colBox!.width + 2);

      // Columns keep readable width rather than collapsing to one character per line.
      const firstCellBox = app.layout("text:会话调度");
      const secondCellBox = app.layout("text:node-east-01");
      expect(firstCellBox).not.toBeNull();
      expect(secondCellBox).not.toBeNull();
      expect(firstCellBox!.height).toBeLessThan(36);
      expect(secondCellBox!.height).toBeLessThan(36);
    } finally {
      app.dispose();
    }
  }, 30_000);
});
