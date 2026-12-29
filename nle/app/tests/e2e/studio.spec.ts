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
async function menu(p: Page, title: string, item: RegExp) {
  await button(p, title).click();
  await p.getByRole("menuitem", { name: item }).click();
}
async function assist(p: Page) {
  await p.keyboard.press("Control+.");
  await expect(p.getByRole("dialog")).toBeVisible();
}
async function jump(p: Page, time: string, monitor = "Go to time") {
  await button(p, monitor).click();
  const input = p.getByLabel("Timecode", { exact: true });
  await input.fill(time);
  await input.press("Enter");
}
async function fresh(p: Page) {
  await menu(p, "File", /New project/);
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
  await menu(p, "Edit", /Edit history/);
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
  await jump(p, "1", "Go to source time");
  await p.keyboard.press("i");
  await jump(p, "3", "Go to source time");
  await p.keyboard.press("o");
  await expect(button(p, "Go to time")).toHaveText("00:00:10:22");
  await button(p, "Insert 2.0s").click();
  await expect(p.locator(".clip.video")).toHaveCount(8);
  // The source stays loaded with its range, and the transport returns to the sequence.
  await expect(button(p, "Insert 2.0s")).toBeVisible();
  await p.keyboard.press("Home");
  await expect(button(p, "Go to time")).toHaveText("00:00:00:00");
  await expect(button(p, "Go to source time")).not.toHaveText("00:00:00:00");
  await button(p, "Clear search").click();
  await button(p, "List view").click();
  await expect(p.locator(".assets.list .asset")).toHaveCount(11);
});
test("build, compare, reject, apply as a single undo, then opt in", async ({ studio: p }) => {
  const v = p.locator(".clip.video");
  await assist(p);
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
  await assist(p);
  await button(p, "Preview edit").click();
  await button(p, "Apply edit").click();
  await expect(v).toHaveCount(8);
  await p.locator(".bar-left [aria-label=Undo]").click();
  await expect(v).toHaveCount(6);
  await assist(p);
  await p.getByRole("switch", { name: "Automatic edits" }).click();
  await button(p, "Apply edit").click();
  await expect(v).toHaveCount(8);
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await p.reload();
  await assist(p);
  await expect(p.getByRole("switch", { name: "Automatic edits" })).toHaveAttribute("aria-checked", "false");
});
test("imported shot list checks sources, keeps media private and rejects stale drafts", async ({
  studio: p,
}) => {
  await assist(p);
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
  await menu(p, "File", /Recent projects/);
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
  await menu(p, "ReFilm menu", /AI Assist/);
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
  await button(p, "Effects").click();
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
  await assist(p);
  await p.getByLabel("Soundtrack").selectOption("reel-Altitude");
  await p.getByRole("switch", { name: "Cut to music" }).click();
  await p.getByRole("switch", { name: "Opening title" }).click();
  await button(p, "Preview edit").click();
  await expect(p.locator(".review-list")).toContainText("8 added · 6 removed");
  await expect(p.locator(".review-list")).not.toContainText("clip_id");
  await button(p, "Compare").click();
  await button(p, "Next cut").click();
  await button(p, "Dismiss").click();
  await expect(button(p, "Go to time")).toHaveText("00:00:06:00");
  await expect(p.locator(".clip.video")).toHaveCount(6);
});

test("workspaces arrange the panels and menus follow the pointer", async ({ studio: p }) => {
  const upper = p.getByRole("navigation", { name: "Source and control panels" });
  await expect(upper.getByRole("button", { name: "Effect Controls" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button(p, "Color workspace").click();
  await expect(p.locator(".rf-scopes-canvas")).toBeVisible();
  await expect(p.locator(".clip-controls")).toBeVisible();
  await expect(p.getByRole("tab", { name: "Color" })).toHaveAttribute("aria-selected", "true");
  await button(p, "Audio workspace").click();
  for (const name of ["Monitor", "V1", "A1", "A2"])
    await expect(p.locator(".mix-channel").getByRole("heading", { name, exact: true })).toBeVisible();
  await button(p, "Editing workspace").click();
  await expect(p.locator(".clip-controls")).toHaveCount(0);
  await button(p, "File").click();
  await expect(p.getByRole("menuitem", { name: /New project/ })).toBeVisible();
  await p.getByRole("button", { name: "Sequence", exact: true }).hover();
  await expect(p.getByRole("menuitem", { name: /Sequence settings/ })).toBeVisible();
  await expect(p.getByRole("menu")).toHaveCount(1);
  await p.keyboard.press("ArrowRight");
  await expect(p.getByRole("menuitem", { name: /Next marker/ })).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(p.getByRole("menu")).toHaveCount(0);
});

test("effects drop onto the clip under the pointer", async ({ studio: p }) => {
  await button(p, "Effects").click();
  await p.getByLabel("Search effects").fill("dissolve");
  await expect(p.locator(".effects .tiles button")).toHaveCount(1);
  const glacier = p.getByRole("button", { name: "Glacier.mp4 on V1" });
  const box = (await glacier.boundingBox())!;
  await button(p, "Dissolve").dragTo(glacier, { targetPosition: { x: box.width - 14, y: 40 } });
  await expect(glacier).toHaveAttribute("aria-pressed", "true");
  await expect(glacier.locator(".fade.out")).toHaveCount(1);
  await expect(glacier.locator(".fade.in")).toHaveCount(0);
  await p.keyboard.press("Control+z");
  await expect(glacier.locator(".fade")).toHaveCount(0);
});

test("track headers, clip menu and scrubbed values edit the sequence", async ({ studio: p }) => {
  await button(p, "Mute A1").click();
  await expect(p.locator(".clip.audio.off")).toHaveCount(1);
  await button(p, "Unmute A1").click();
  await button(p, "Untarget V1").click();
  await expect(button(p, "Target V1")).toHaveAttribute("aria-pressed", "false");
  const falls = p.getByRole("button", { name: "Falls.mp4 on V1" });
  await falls.click({ button: "right" });
  await p.getByRole("menuitem", { name: "Enable" }).click();
  await expect(falls).toHaveClass(/off/);
  await falls.click({ button: "right" });
  await p.getByRole("menuitem", { name: "Forest label" }).click();
  await expect(falls).toHaveAttribute("style", /3f8a55/);
  // Drag a blue value sideways, as in other editors, and get one undo step.
  const scale = p.getByLabel("Scale value", { exact: true });
  const from = (await scale.boundingBox())!;
  await p.mouse.move(from.x + 12, from.y + 8);
  await p.mouse.down();
  await p.mouse.move(from.x + 52, from.y + 8, { steps: 6 });
  await p.mouse.up();
  await expect.poll(async () => +(await scale.inputValue())).toBeGreaterThan(110);
  await p.keyboard.press("Control+z");
  await expect(scale).toHaveValue("100");
});

test("agent control explains where agents connect", async ({ studio: p }) => {
  await p.getByRole("button", { name: /^Agent control/ }).click();
  await expect(p.getByRole("dialog")).toContainText("./nle/studio");
  await expect(p.getByRole("switch", { name: "Automatic edits" })).toHaveAttribute("aria-checked", "false");
});

/** The first picture appears once its video has loaded. */
async function painted(p: Page) {
  await expect.poll(() => pixels(p)).toBeGreaterThan(100_000);
  return pixels(p);
}
test("effects stack, animate, switch off and undo", async ({ studio: p }) => {
  await button(p, "Effects").click();
  const before = await painted(p);
  await button(p, "Invert").click();
  await expect(p.getByLabel("Amount value")).toHaveValue("100");
  await expect.poll(() => pixels(p)).not.toBe(before);
  await button(p, "Glow").click();
  await expect(p.locator(".effect-item")).toHaveCount(2);
  await p.locator(".effect-item").last().getByRole("button", { name: "Add amount keyframe" }).click();
  await expect(p.getByLabel("Glow easing")).toHaveValue("ease_in_out");
  await p.getByLabel("Glow easing").selectOption("linear");
  await expect(p.getByLabel("Glow easing")).toHaveValue("linear");
  await button(p, "Remove glow").click();
  await p.getByRole("switch", { name: "Turn off invert" }).click();
  await expect.poll(async () => Math.abs((await pixels(p)) - before)).toBeLessThan(before * 0.01);
  await p.keyboard.press("Control+z");
  await expect(p.getByRole("switch", { name: "Turn off invert" })).toBeVisible();
});

test("adjustment layers, layouts and animated titles change the picture", async ({ studio: p }) => {
  const clips = p.locator(".clip");
  const count = await clips.count();
  const before = await painted(p);
  await p.getByRole("button", { name: "Bottom right corner" }).click();
  await expect.poll(() => pixels(p)).toBeLessThan(before * 0.4);
  await button(p, "Fit in frame").click();
  await expect.poll(async () => Math.abs((await pixels(p)) - before)).toBeLessThan(before * 0.01);
  await menu(p, "Sequence", /Add adjustment layer/);
  await expect(p.getByRole("button", { name: "Adjustment layer on V2" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await p.getByLabel("Exposure value").fill("-2");
  await p.getByLabel("Exposure value").press("Enter");
  await expect.poll(() => pixels(p)).toBeLessThan(before * 0.6);
  await p.getByLabel("Project panels").getByRole("button", { name: "Text" }).click();
  await p.getByRole("button", { name: /^Pop title/ }).click();
  await expect(clips).toHaveCount(count + 2);
  await expect(p.getByLabel("Text animation")).toHaveValue("pop");
  // The playhead moves past the entrance, so the new title is on screen.
  await expect(p.getByLabel("Sequence time")).not.toContainText("00:00:10:22");
});

test("freeze, trim to playhead, stretch and paste keep the timeline whole", async ({ studio: p }) => {
  const summit = p.getByRole("button", { name: "Summit.mp4 on V1" });
  await button(p, "Freeze frame").click();
  await expect(summit).toHaveCount(3);
  await expect(p.getByText("[Frozen]")).toBeVisible();
  await p.keyboard.press("Control+z");
  await expect(summit).toHaveCount(1);
  const width = async () => (await summit.boundingBox())!.width;
  const full = await width();
  await p.keyboard.press("w");
  await expect.poll(width).toBeLessThan(full * 0.7);
  await p.keyboard.press("Control+z");
  await expect.poll(width).toBeGreaterThan(full * 0.98);
  await p.keyboard.press("r");
  const box = (await summit.boundingBox())!;
  await p.mouse.move(box.x + box.width / 2, box.y + 50);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width / 2 - 60, box.y + 50, { steps: 5 });
  await expect(p.locator(".ghost")).toContainText("% speed");
  await p.mouse.up();
  await expect(summit.locator("small")).toContainText("%");
  await p.keyboard.press("v");
  // Cut and paste brings back the same speed.
  await p.keyboard.press("Control+x");
  await expect(summit).toHaveCount(0);
  await p.keyboard.press("Control+v");
  await expect(summit.locator("small")).toContainText("%");
});

test("the guide leads to each step and a frame can be saved", async ({ studio: p }) => {
  await button(p, "Getting started").click();
  await expect(p.locator(".guide li")).toHaveCount(5);
  await button(p, "Browse effects").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await expect(p.getByLabel("Search effects")).toBeVisible();
  const saved = p.waitForEvent("download");
  await p.keyboard.press("Control+Shift+e");
  const file = readFileSync((await (await saved).path())!);
  expect(file.subarray(1, 4).toString()).toBe("PNG");
  expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([1920, 1080]);
});
/** Two cameras on one moving subject. The second started 2.5 seconds later. */
function cameras(dir: string) {
  const a = dir + "/wide.mp4",
    b = dir + "/close.mp4";
  const run = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  const sound =
    "aevalsrc='0.6*sin(2*PI*(300+80*floor(t*3.7))*t)*gt(sin(t*t*1.3+2*sin(t*5)),0.1)':d=12:s=48000";
  run(
    ...[
      "-f",
      "lavfi",
      "-i",
      "color=0x384858:s=640x360:r=30:d=12",
      "-f",
      "lavfi",
      "-i",
      "testsrc=s=80x80:r=30:d=12",
    ],
    ...["-f", "lavfi", "-i", sound, "-filter_complex", "[0][1]overlay=x='60+36*t':y='120+50*sin(t)'"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", a],
  );
  run(
    ...["-ss", "2.5", "-i", a, "-vf", "hue=h=120,hflip", "-af", "volume=0.4,highpass=f=200"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", b],
  );
  return [a, b];
}
const project = (p: Page) =>
  p.evaluate(async () => {
    const path = "/src/store/useStudioStore.ts";
    return (await import(path)).studio().project;
  });
test("cameras line up by sound, cut live and a mask follows its subject", async ({ studio: p }, info) => {
  const files = cameras(info.outputDir.replace(/[^/]+$/, "").replace(/\/$/, ""));
  await fresh(p);
  await importFiles(p, files);
  await menu(p, "Sequence", /Create multicam/);
  const dialog = p.getByRole("dialog");
  await dialog.getByRole("button", { name: /wide/ }).click();
  await dialog.getByRole("button", { name: /close.mp4/ }).click();
  await dialog.getByRole("button", { name: "Create multicam", exact: true }).click();
  await expect(p.locator(".clip.video")).toHaveCount(1);
  const angles = (await project(p)).multicams[0].angles;
  expect(Math.abs(angles[1].offset_us + 2.5e6)).toBeLessThan(20_000);
  // Cutting keeps the picture in time and the sound whole.
  await jump(p, "00:00:03:00");
  await button(p, "Cut to close").click();
  await expect(p.locator(".clip.video")).toHaveCount(2);
  await expect(p.locator(".clip.audio")).toHaveCount(1);
  await expect(button(p, "Cut to close")).toHaveAttribute("aria-pressed", "true");
  await p.keyboard.press("Control+z");
  await expect(p.locator(".clip.video")).toHaveCount(1);

  await jump(p, "00:00:01:00");
  await p.locator(".clip.video").click({ position: { x: 90, y: 30 } });
  await jump(p, "00:00:01:00");
  await p.getByRole("tab", { name: "Video", exact: true }).click();
  await button(p, "Mask").click();
  await button(p, "Box").click();
  await expect(button(p, "Move mask")).toBeVisible();
  const handle = async (name: string, x: number, y: number) => {
    const from = (await button(p, name).boundingBox())!,
      picture = (await p.locator(".monitor .picture").first().boundingBox())!;
    await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await p.mouse.down();
    await p.mouse.move(picture.x + picture.width * x, picture.y + picture.height * y, { steps: 6 });
    await p.mouse.up();
  };
  // At one second the recording is 3.5 seconds in.
  const [cx, cy] = [(100 + 36 * 3.5) / 640, (160 + 50 * Math.sin(3.5)) / 360];
  await handle("Move mask", cx, cy);
  await handle("Resize mask", cx + 0.075, cy + 0.135);
  await button(p, "Follow what's inside").click();
  await expect(button(p, "Add a title that follows")).toBeEnabled({ timeout: 20_000 });
  const keys = (await project(p)).tracks.flatMap((t: { clips: unknown[] }) => t.clips)[0].keyframes["mask.x"];
  const last = keys[keys.length - 1];
  expect(Math.abs(last.value - ((100 + 36 * (2.5 + last.time_us / 1e6)) / 640 - 0.5))).toBeLessThan(0.012);
  await button(p, "Add a title that follows").click();
  await expect(p.locator(".clip.title")).toHaveCount(1);
});
test("clips play backwards and ramp, and Undo restores them", async ({ studio: p }) => {
  await p.locator(".clip.video").nth(1).click();
  const before = await project(p);
  await p.getByRole("tab", { name: "Speed", exact: true }).click();
  await p.getByRole("switch", { name: "Play backwards" }).click();
  await expect(p.locator(".clip.video").nth(1)).toContainText("Reversed");
  await button(p, "Slow middle").click();
  await expect(p.locator(".clip.video").nth(1)).toContainText("Speed ramp");
  const middle = p.getByRole("slider", { name: "Speed at 50% of the clip" });
  await expect(middle).toHaveAttribute("aria-valuetext", "0.35×");
  await middle.press("ArrowUp");
  await expect(middle).toHaveAttribute("aria-valuetext", /0\.3[89]×/);
  await p.keyboard.press("Control+z");
  await p.keyboard.press("Control+z");
  await p.keyboard.press("Control+z");
  await expect.poll(async () => (await project(p)).tracks).toEqual(before.tracks);
});
test("plugins and lookup tables change the picture in the browser", async ({ studio: p }) => {
  await p.locator(".clip.video").nth(2).click();
  await jump(p, "00:00:10:12");
  await p.getByRole("tab", { name: "Color", exact: true }).click();
  await button(p, "LUT").click();
  const plain = await pixels(p);
  const rows = Array.from({ length: 8 }, (_, i) => [1 - (i & 1), 1 - ((i >> 1) & 1), 1 - (i >> 2)].join(" "));
  let chooser = p.waitForEvent("filechooser");
  await button(p, "Choose a .cube file").click();
  const cube = {
    name: "negative.cube",
    mimeType: "text/plain",
    buffer: Buffer.from("LUT_3D_SIZE 2\n" + rows.join("\n")),
  };
  await (await chooser).setFiles([cube]);
  await expect(button(p, "Remove negative.cube")).toBeVisible();
  await expect.poll(async () => Math.abs((await pixels(p)) - plain) / plain).toBeGreaterThan(0.05);
  await button(p, "Remove negative.cube").click();
  await expect.poll(() => pixels(p)).toBe(plain);

  await p.getByRole("navigation", { name: "Project panels" }).getByText("Effects", { exact: true }).click();
  chooser = p.waitForEvent("filechooser");
  await button(p, "Add plugin").click();
  const file = (name: string, body: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(
      `// name: ${name}\n// setting: level "Level" 0 1 0.5\nvec4 effect(vec2 uv) { ${body} }`,
    ),
  });
  await (
    await chooser
  ).setFiles([file("Dim", "return vec4(pick(uv).rgb * u_level, 1.0);"), file("Broken", "return missing;")]);
  await expect(p.getByText("Could not add Broken")).toBeVisible();
  await button(p, "Dim").click();
  await expect.poll(async () => (await pixels(p)) / plain).toBeLessThan(0.6);
  await expect(p.getByLabel("Level value")).toHaveValue("0.5");
  await p.keyboard.press("Control+z");
  await expect.poll(() => pixels(p)).toBe(plain);
});
