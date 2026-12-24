import { describe, expect, it, vi } from "vite-plus/test";

import {
  createPdfResponsiveZoomController,
  type PdfResponsiveZoomTarget,
} from "./pdfResponsiveZoom";

function createTarget(initialScale: number, scaleValue = String(initialScale)) {
  let currentScale = initialScale;
  let currentScaleValue = scaleValue;
  let pageWidth = 800;
  let scaleValueWrites = 0;
  const target: PdfResponsiveZoomTarget = {
    currentPageNumber: 1,
    get currentScale() {
      return currentScale;
    },
    set currentScale(value) {
      currentScale = value;
      currentScaleValue = String(value);
    },
    get currentScaleValue() {
      return currentScaleValue;
    },
    set currentScaleValue(value) {
      currentScaleValue = value;
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) currentScale = numeric;
      else if (value === "page-actual") currentScale = 1;
      scaleValueWrites += 1;
    },
    getPageView: () => ({ width: pageWidth * currentScale, scale: currentScale }),
    update: vi.fn(),
  };
  return {
    target,
    setPageWidth: (width: number) => {
      pageWidth = width;
    },
    scaleValueWrites: () => scaleValueWrites,
  };
}

describe("responsive PDF zoom", () => {
  it("temporarily shrinks a manual zoom and restores the exact preference", () => {
    const controller = createPdfResponsiveZoomController();
    const { target } = createTarget(1.25);
    controller.capturePreference(target);

    controller.reconcile(target, 560);
    expect(target.currentScale).toBeCloseTo(0.7);
    expect(controller.isConstrained()).toBe(true);
    expect(controller.persistedScaleValue()).toBe("1.25");

    controller.reconcile(target, 1_010);
    expect(target.currentScale).toBe(1.25);
    expect(controller.isConstrained()).toBe(false);
    expect(controller.persistedScaleValue()).toBe("1.25");
  });

  it("ignores transient responsive scale events but accepts external scale changes", () => {
    const controller = createPdfResponsiveZoomController();
    const { target } = createTarget(1.25);
    controller.capturePreference(target);
    controller.reconcile(target, 560);
    expect(controller.persistedScaleValue()).toBe("1.25");

    target.currentScaleValue = "0.9";
    controller.observeScaleChange(target, 0.9);

    expect(controller.persistedScaleValue()).toBe("0.9");
    expect(controller.isConstrained()).toBe(false);
  });
});
