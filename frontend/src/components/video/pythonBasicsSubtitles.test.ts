import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const subtitlePath = fileURLToPath(new URL("../../../public/subtitles/01-python-basics.vtt", import.meta.url));
const subtitles = readFileSync(subtitlePath, "utf8");
const narration = [
  "Welcome to the Python Programming Masterclass on Vidora. In this first lesson, we establish your foundations: understanding Python's design philosophy, mastering variables and primitive data types, and writing robust control flow logic.",
  "In Python, variables are references to objects stored in memory. We work with fundamental primitives like integers, floats, booleans, and strings. With modern f-strings, injecting expressions directly into text is both intuitive and highly performant.",
  "Logic branching in Python uses if, elif, and else statements. Because indentation defines code blocks, your logic stays visually clear and structured. Python evaluates truthiness naturally, allowing you to write expressive conditions without boilerplate.",
  "Iterating through collections is where Python truly shines. The for-in loop traverses lists effortlessly, while the enumerate function provides clean access to item indexes. When combined with list comprehensions, data transformation becomes concise and expressive.",
  "To conclude this lesson: you have mastered Python basics, from variable assignment and string formatting to logical branching and loops. In our next lesson, we will explore functions and core data structures like dictionaries and sets. Thank you for learning with Vidora!",
].join(" ");

function words(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+(?:'[a-z0-9]+)?/g) ?? [];
}

function timestamp(value: string): number {
  const match = value.match(/^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/);
  if (!match) throw new Error(`Invalid WebVTT timestamp: ${value}`);
  const [, hours, minutes, seconds, milliseconds] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(milliseconds) / 1000;
}

describe("Python Basics subtitle asset", () => {
  it("covers the narration, including the next-lesson sentence", () => {
    expect(subtitles.split(/\r?\n/, 1)[0]).toBe("WEBVTT");
    const cueBlocks = subtitles.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).filter((block) =>
      !block.startsWith("WEBVTT") && !block.startsWith("NOTE"));
    const cueText: string[] = [];

    for (const block of cueBlocks) {
      const lines = block.split(/\r?\n/);
      expect(lines[0]).toMatch(/^\d+$/);
      const timing = lines[1]?.match(/^(.+) --> (.+)$/);
      expect(timing).not.toBeNull();
      expect(lines.slice(2).length).toBeLessThanOrEqual(2);
      expect(lines.slice(2).every((line) => line.length <= 74)).toBe(true);
      cueText.push(lines.slice(2).join(" "));
    }

    const transcript = cueText.join(" ");
    expect(words(transcript)).toEqual(words(narration));
    expect(words(narration)).toHaveLength(180);
    expect(transcript).toContain(
      "In our next lesson, we will explore functions and core data structures like dictionaries and sets.",
    );
  });

  it("keeps cues chronological, non-overlapping, and within the narration duration", () => {
    const cueBlocks = subtitles.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).filter((block) =>
      !block.startsWith("WEBVTT") && !block.startsWith("NOTE"));
    const intervals = cueBlocks.map((block) => {
      const timing = block.split(/\r?\n/)[1]?.match(/^(.+) --> (.+)$/);
      expect(timing).not.toBeNull();
      return [timestamp(timing![1]), timestamp(timing![2])] as const;
    });

    expect(intervals.length).toBeGreaterThan(0);
    for (const [start, end] of intervals) expect(end).toBeGreaterThan(start);
    for (let index = 1; index < intervals.length; index += 1) {
      expect(intervals[index][0]).toBeGreaterThanOrEqual(intervals[index - 1][1]);
    }
    expect(intervals.at(-1)![1]).toBeGreaterThan(98);
    expect(intervals.at(-1)![1]).toBeLessThan(99.88);
  });
});
