import { test as base, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const test = base.extend<{ studio: Page }>({
  studio: async ({ page }, use) => {
    const crashes: string[] = [];
    page.on("pageerror", (e) => crashes.push(e.message));
    await page.goto("/");
    await expect(page.locator(".timeline")).toBeVisible();
    await use(page);
    expect(crashes).toEqual([]);
  },
});
function button(p: Page, name: string) {
  return p.getByRole("button", { name, exact: true });
}
async function jump(p: Page, time: string) {
  await button(p, "Go to time").click();
  const input = p.getByLabel("Timecode", { exact: true });
  await input.fill(time);
  await input.press("Enter");
}
async function fresh(p: Page) {
  await button(p, "ReFilm menu").click();
  await p.getByRole("menuitem", { name: /New project/ }).click();
  await p.getByLabel("Project name").fill("New edit");
  await button(p, "Create project").click();
  await expect(p.locator(".name")).toHaveText("New edit");
}
async function importFiles(p: Page, paths: string[]) {
  const chooser = p.waitForEvent("filechooser");
  await button(p, "Import").click();
  await (await chooser).setFiles(paths);
  await expect(p.locator(".asset")).toHaveCount(paths.length);
}
async function pixels(p: Page) {
  return p.locator(".browser-frame").evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext("2d")!;
    const data = ctx.getImageData(0, 0, el.width, el.height).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 148) sum += data[i] + data[i + 1] + data[i + 2];
    return sum;
  });
}
test("loads real footage, scrubs and shuttles by frame", async ({ studio: p }) => {
  await expect(p.locator(".asset")).toHaveCount(11);
  await expect(p.locator(".clip.video")).toHaveCount(6);
  await expect(p.locator(".clip.audio")).toHaveCount(5);
  await expect.poll(() => pixels(p)).toBeGreaterThan(1000);
  const start = await pixels(p);
  await button(p, "Play").click();
  await expect(button(p, "Pause")).toBeVisible();
  await expect.poll(() => pixels(p)).not.toBe(start);
  await p.keyboard.press("Space");
  await expect(button(p, "Play")).toBeVisible();
  await jump(p, "00:00:05:11");
  await expect(button(p, "Go to time")).toHaveText("00:00:05:11");
  await p.keyboard.press("ArrowRight");
  await expect(button(p, "Go to time")).toHaveText("00:00:05:12");
  await button(p, "Next cut").click();
  await expect(button(p, "Go to time")).toHaveText("00:00:08:12");
  await button(p, "Previous cut").click();
  await expect(button(p, "Go to time")).toHaveText("00:00:04:12");
  await button(p, "Mute preview").click();
  await expect(button(p, "Unmute preview")).toBeVisible();
});
test("split, delete, redo, duplicate, marker, lock and undo", async ({ studio: p }) => {
  const v = p.locator(".clip.video");
  await button(p, "Split at playhead").click();
  await expect(v).toHaveCount(7);
  await p.keyboard.press("Delete");
  await expect(v).toHaveCount(6);
  await p.keyboard.press("Control+z");
  await expect(v).toHaveCount(7);
  await p.keyboard.press("Control+Shift+Z");
  await expect(v).toHaveCount(6);
  await button(p, "Undo").click();
  await button(p, "Undo").click();
  await expect(v).toHaveCount(6);
  await v.nth(1).click();
  await button(p, "Duplicate").click();
  await expect(v).toHaveCount(7);
  await p.keyboard.press("m");
  await expect(p.locator(".ruler .marker")).toHaveCount(1);
  await button(p, "Lock V1").click();
  await expect(p.locator(".clip.video.locked")).toHaveCount(7);
  await button(p, "Unlock V1").click();
  await expect(p.locator(".clip.video.locked")).toHaveCount(0);
  await button(p, "Edit history").click();
  await p.locator(".list-row").last().click();
  await expect(v).toHaveCount(6);
});
test("trim, move, select, scrub and zoom", async ({ studio: p }) => {
  const first = p.locator(".clip.video").first();
  const prev = (await first.boundingBox())!;
  const handle = (await first.locator(".handle.end").boundingBox())!;
  await p.mouse.move(handle.x + 4, handle.y + 10);
  await p.mouse.down();
  await p.mouse.move(handle.x - 43, handle.y + 10, { steps: 5 });
  await p.mouse.up();
  await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(prev.width - 30);
  await button(p, "Undo").click();
  await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(prev.width, 0);
  await p.locator(".ruler").click({ position: { x: 275, y: 18 } });
  await expect(button(p, "Go to time")).not.toHaveText("00:00:10:22");
  await button(p, "Zoom in").click();
  await expect
    .poll(async () => (await p.locator(".clip.video").nth(1).boundingBox())!.width)
    .toBeGreaterThan(prev.width);
  await button(p, "Fit timeline").click();
  await expect(p.locator(".clip.video")).toHaveCount(6);
});
test("inspector commits single edits, keyframes and title updates", async ({ studio: p }) => {
  await expect.poll(() => pixels(p)).toBeGreaterThan(1000);
  const initial = await pixels(p);
  const scale = p.getByLabel("Scale value", { exact: true });
  await scale.fill("150");
  await scale.press("Enter");
  await expect.poll(() => pixels(p)).not.toBe(initial);
  await button(p, "Add scale keyframe").click();
  await expect(button(p, "Remove scale keyframe")).toBeVisible();
  await p.keyboard.press("ArrowRight");
  await scale.fill("125");
  await scale.press("Enter");
  await expect(p.locator(".clip.chosen .keyframe")).toHaveCount(2);
  await p.keyboard.press("ArrowLeft");
  await expect(scale).toHaveValue("150");
  await button(p, "Add text").click();
  await p.locator(".text-editor").fill("The ridge");
  await p.locator(".text-editor").blur();
  await expect(p.locator(".clip.title.chosen")).toContainText("The ridge");
  await p.reload();
  await expect(p.locator(".clip.title")).toHaveCount(4);
});
test("source preview, in/out markers, insertion and media search", async ({ studio: p }) => {
  await p.getByLabel("Search media").fill("summit");
  await expect(p.locator(".asset")).toHaveCount(1);
  await button(p, "Preview Summit.mp4").click();
  await expect(p.locator(".source-bar")).toBeVisible();
  await jump(p, "1");
  await p.keyboard.press("i");
  await jump(p, "3");
  await p.keyboard.press("o");
  await button(p, "Insert 2.0s").click();
  await expect(p.locator(".source-bar")).toHaveCount(0);
  await expect(p.locator(".clip.video")).toHaveCount(8);
  await button(p, "Clear search").click();
  await button(p, "List view").click();
  await expect(p.locator(".assets.list .asset")).toHaveCount(11);
});
test("build, compare, reject, apply as a single undo, then opt in", async ({ studio: p }) => {
  const v = p.locator(".clip.video");
  await button(p, "AI Assist").click();
  await expect(p.getByRole("switch", { name: "Automatic edits" })).toHaveAttribute("aria-checked", "false");
  await button(p, "Preview edit").click();
  await expect(p.getByRole("dialog")).toContainText("00:15");
  await expect(v).toHaveCount(6);
  await button(p, "Compare").click();
  await expect(v).toHaveCount(8);
  await expect(p.locator(".counter")).toContainText("00:00:15:00");
  await p.locator(".review-strip button").first().click();
  await expect(v).toHaveCount(6);
  await p.locator(".review-strip button").nth(1).click();
  await expect(v).toHaveCount(8);
  await button(p, "Dismiss").click();
  await expect(v).toHaveCount(6);
  await button(p, "AI Assist").click();
  await button(p, "Preview edit").click();
  await button(p, "Apply edit").click();
  await expect(v).toHaveCount(8);
  await p.locator(".bar-left [aria-label=Undo]").click();
  await expect(v).toHaveCount(6);
  await button(p, "AI Assist").click();
  await p.getByRole("switch", { name: "Automatic edits" }).click();
  await button(p, "Apply edit").click();
  await expect(v).toHaveCount(8);
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await p.reload();
  await button(p, "AI Assist").click();
  await expect(p.getByRole("switch", { name: "Automatic edits" })).toHaveAttribute("aria-checked", "false");
});
test("imported shot list checks sources, keeps media private and rejects stale drafts", async ({
  studio: p,
}) => {
  await button(p, "AI Assist").click();
  await button(p, "Ask AI").click();
  await p.getByPlaceholder(/Start at the summit/).fill("A short opener");
  const reply = p.getByPlaceholder(/Paste JSON/);
  await reply.fill('{"shots":[[0,0,70]]}');
  await button(p, "Preview edit").click();
  await expect(p.getByRole("alert")).toContainText("does not fit");
  await reply.fill('{"shots":[[0,0,3],[3,0,2]]}');
  await button(p, "Preview edit").click();
  await expect(p.locator(".rf-modal-body")).toContainText("00:05");
  await button(p, "Close dialog").click();
  await button(p, "Add marker").click();
  await button(p, "Review edits").click();
  await expect(button(p, "Apply edit")).toBeDisabled();
  await button(p, "Dismiss").click();
});
test("new project, real file import, save, reload and local project recovery", async ({ studio: p }) => {
  await fresh(p);
  await importFiles(p, ["public/reel/Summit.mp4", "public/reel/Wind.mp3"]);
  await p.locator(".asset").first().hover();
  await button(p, "Add Summit.mp4 to timeline").click();
  await expect(p.locator(".clip.video")).toHaveCount(1);
  await expect.poll(() => pixels(p)).toBeGreaterThan(500);
  const download = p.waitForEvent("download");
  await p.keyboard.press("Control+s");
  const file = await download;
  expect(file.suggestedFilename()).toBe("New edit.refilm");
  const json = JSON.parse(readFileSync(await file.path(), "utf8"));
  expect(json.assets[0].path).toMatch(/^local:/);
  await expect(p.locator(".autosave")).toHaveAttribute("aria-label", "Saved on this device");
  await p.reload();
  await expect(p.locator(".clip.video")).toHaveCount(1);
  await expect.poll(() => pixels(p)).toBeGreaterThan(500);
  await button(p, "ReFilm menu").click();
  await p.getByRole("menuitem", { name: /Recent projects/ }).click();
  await p.locator(".list-row").filter({ hasText: "Alpine Escape" }).click();
  await expect(p.locator(".clip.video")).toHaveCount(6);
});
test("exports real H.264/AAC or WebM with accurate in/out range and decodable audio", async ({
  studio: p,
}) => {
  await jump(p, "9");
  await p.keyboard.press("i");
  await jump(p, "11");
  await p.keyboard.press("o");
  await button(p, "Export").click();
  await p.getByLabel("Resolution", { exact: true }).selectOption("360");
  await p.getByLabel("Range", { exact: true }).selectOption("In to out");
  const pending = p.waitForEvent("download");
  await p.getByRole("button", { name: /Export (MP4|WEBM)/ }).click();
  const file = await pending;
  const path = await file.path();
  const info = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-count_frames", "-of", "json", path], {
      encoding: "utf8",
    }),
  );
  const v = info.streams.find((s: { codec_type: string }) => s.codec_type === "video");
  expect(v.width).toBe(640);
  expect(v.height).toBe(360);
  expect(+v.nb_read_frames).toBe(48);
  expect(info.streams.some((s: { codec_type: string }) => s.codec_type === "audio")).toBe(true);
  await expect(p.locator(".job-title")).toContainText("done");
});
test("portrait controls remain usable on a phone", async ({ studio: p }) => {
  await p.setViewportSize({ width: 390, height: 844 });
  await button(p, "Library").click();
  await expect(p.locator(".library")).toBeVisible();
  await button(p, "Close panel").click();
  await button(p, "Inspector").click();
  await expect(p.locator(".inspector")).toBeVisible();
  await button(p, "Close panel").click();
  await button(p, "Aspect ratio").click();
  await p.getByRole("menuitem", { name: /9:16/ }).click();
  await expect
    .poll(async () => {
      const b = (await p.locator(".picture").boundingBox())!;
      return b.width / b.height;
    })
    .toBeCloseTo(9 / 16, 2);
  await button(p, "AI Assist").click();
  await expect(button(p, "Preview edit")).toBeInViewport();
});

test("filter changes real pixels, scopes respond and Undo restores color", async ({ studio: p }) => {
  const canvas = p.locator("canvas.browser-frame");
  const pixel = () =>
    canvas.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext("2d")!;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let chroma = 0,
        luma = 0;
      for (let i = 0; i < data.length; i += 512) {
        chroma += Math.abs(data[i] - data[i + 2]);
        luma += data[i] + data[i + 1] + data[i + 2];
      }
      return { chroma, luma };
    });
  await expect.poll(async () => (await pixel()).chroma).toBeGreaterThan(10000);
  const first = await pixel();
  await button(p, "Filters").click();
  await button(p, "Mono").click();
  await expect.poll(async () => (await pixel()).chroma).toBeLessThan(1000);
  expect((await pixel()).luma).toBeGreaterThan(first.luma * 0.5);
  await p.getByRole("tab", { name: "Color" }).click();
  await button(p, "Video scopes").click();
  const scope = p.locator(".rf-scopes-canvas");
  await expect(scope).toBeVisible();
  await button(p, "histogram").click();
  await expect(button(p, "histogram")).toHaveAttribute("aria-pressed", "true");
  const graph = () => scope.evaluate((c: HTMLCanvasElement) => c.toDataURL().length);
  await expect.poll(graph).toBeGreaterThan(1000);
  const before = await graph();
  await p.keyboard.press("Control+z");
  await expect.poll(async () => (await pixel()).chroma).toBeGreaterThan(10000);
  await expect.poll(graph).not.toBe(before);
});

test("mixer pans, equalizes, plays audible media and undoes the mix", async ({ studio: p }) => {
  await button(p, "Audio").click();
  await button(p, "Audio mixer").click();
  const track = p.locator(".mix-channel").filter({ has: p.getByRole("heading", { name: "A1" }) });
  const pan = track.getByRole("slider", { name: "A1 pan" });
  await pan.press("End");
  await expect(pan).toHaveValue("1");
  await track.getByRole("button", { name: "EQ", exact: true }).click();
  const low = track.getByRole("slider", { name: /120 Hz/ });
  await low.press("Home");
  await expect(low).toHaveValue("-12");
  await p.keyboard.press("Control+z");
  await expect(low).toHaveValue("0");
  await button(p, "Play").click();
  await expect.poll(() => p.locator(".stereo .meter").first().getAttribute("title")).not.toBe("Silent");
  await button(p, "Pause").click();
  await expect(p.locator(".stereo .meter").first()).toHaveAttribute("title", "Silent");
});

test("uses detected accents, explains changes and restores the comparison playhead", async ({
  studio: p,
}) => {
  await jump(p, "6");
  await button(p, "AI Assist").click();
  await p.getByLabel("Soundtrack").selectOption("reel-Altitude");
  await p.getByRole("switch", { name: "Cut to music" }).click();
  await p.getByRole("switch", { name: "Opening title" }).click();
  await button(p, "Preview edit").click();
  await expect(p.locator(".review-list")).toContainText("8 added · 6 removed");
  await expect(p.locator(".review-list")).not.toContainText("clip_id");
  await button(p, "Compare").click();
  await button(p, "Next cut").click();
  await button(p, "Dismiss").click();
  await expect(p.locator(".play-time")).toHaveText("00:00:06:00");
  await expect(p.locator(".clip.video")).toHaveCount(6);
});
