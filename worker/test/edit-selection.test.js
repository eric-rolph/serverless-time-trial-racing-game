import { describe, expect, it } from "vitest";
import { locations } from "../test-edits.mjs";

const file = "test/new-lap.test.ts";
const source = [
  "const rain: number = 2;",
  'describe("controls", () => {',
  '  it("brakes", () => {',
  "    expect(rain).toBe(2);",
  "  });",
  '  test("shifts", () => {});',
  '  it.each([1,2])("laps %i", n => expect(n).toBeTruthy());',
  "});",
].join("\r\n");

describe("local feedback for edited tests", () => {
  it("uses the first line of the call when editing a body, including on Windows", () => {
    expect(locations(file, source, "@@ -4 +4 @@ controls")).toEqual([file + ":3"]);
  });
  it("keeps every test touched by multiple hunks in one file and handles a repeated row", () => {
    const patch = "@@ -2,0 +3,3 @@\n@@ -5 +4 @@\n@@ -6,2 +6,2 @@";
    expect(locations(file, source, patch)).toEqual([file + ":3", file + ":6", file + ":7"]);
  });
  it.each(["@@ -1 +1 @@", "@@ -5 +4,0 @@", ""])("falls back to the file for a helper, removal or missing range (%s)", patch => {
    expect(locations(file, source, patch)).toEqual([file]);
  });
  it("uses the invocation after a multiline input table for all its cases", () => {
    const source = 'it.each([\n  [1], [2],\n])("row %i", n => {\n  expect(n).toBeTruthy();\n});';
    for (const patch of ["@@ -2 +2 @@", "@@ -4 +4 @@"]) {
      expect(locations(file, source, patch)).toEqual([file + ":3"]);
    }
  });
  it("leaves broken input and annotated tests to Vitest", () => {
    expect(locations(file, "it('unfinished', () => {", "@@ -1 +1 @@")).toEqual([file]);
    expect(locations(file, "test.concurrent('x', () => {});", "@@ -1 +1 @@")).toEqual([file]);
  });
});
