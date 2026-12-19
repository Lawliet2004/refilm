import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/trackDelete.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { buildDeleteTrackCommand } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("empty track uses direct track.remove command", () => {
  assert.deepEqual(
    buildDeleteTrackCommand({ id: "track_1", clips: [] }),
    { type: "track.remove", payload: { trackId: "track_1" } },
  );
});

test("non-empty track uses atomic edit.batch removing clips and attached layers before track.remove", () => {
  assert.deepEqual(
    buildDeleteTrackCommand({ id: "v2", clips: [{ id: "c1" }, { id: "c2" }] }),
    {
      type: "edit.batch",
      payload: {
        commands: [
          {
            type: "clip.batch",
            payload: { action: "remove", clipIds: ["c1", "c2"], includeAttached: true },
          },
          {
            type: "track.remove",
            payload: { trackId: "v2" },
          },
        ],
      },
    },
  );
});
