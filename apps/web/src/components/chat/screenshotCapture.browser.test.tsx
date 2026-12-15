import { describe, expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { captureElementToPngBlob, resolveScreenshotTheme } from "./screenshotCapture";

const SAMPLE_TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

describe("captureElementToPngBlob", () => {
  it("rasterizes a styled chat bubble card with embedded media into a valid 2x PNG blob", async () => {
    await using screen = await render(
      <div
        data-testid="capture-target"
        data-screenshot-export-card="true"
        style={{
          width: "360px",
          padding: "20px",
          background: "#f4f7f5",
          color: "#1b2a22",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div
          style={{
            borderRadius: "16px",
            border: "1px solid #c9d8cf",
            background: "#ffffff",
            padding: "16px",
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: "10px" }}>导出长截图测试</div>
          <div
            style={{
              background: "#e5efe9",
              borderRadius: "12px",
              padding: "10px 14px",
              marginBottom: "10px",
            }}
          >
            这是一条用户气泡消息
          </div>
          <img src={SAMPLE_TINY_PNG} alt="sample" style={{ width: "24px", height: "24px" }} />
        </div>
      </div>,
    );

    const target = screen.getByTestId("capture-target").element() as HTMLElement;
    const theme = resolveScreenshotTheme("light", "light");
    const result = await captureElementToPngBlob(target, {
      resolvedTheme: theme,
      preferredScale: 2,
    });

    expect(result.blob.type).toBe("image/png");
    expect(result.width).toBeGreaterThanOrEqual(360);
    expect(result.height).toBeGreaterThan(80);
    expect(result.pixelWidth).toBe(Math.round(result.width * result.scale));
    expect(result.pixelHeight).toBe(Math.round(result.height * result.scale));

    const header = new Uint8Array(await result.blob.slice(0, 8).arrayBuffer());
    // Standard PNG signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(header)).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(result.blob.size).toBeGreaterThan(500);
  });
});
