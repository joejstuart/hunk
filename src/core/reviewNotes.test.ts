import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	loadPersistedReviewNotes,
	resolveReviewNotesPath,
	savePersistedReviewNotes,
	type PersistedReviewNote,
} from "./reviewNotes";

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "hunk-review-notes-"));
	tempDirs.push(dir);
	return dir;
}

function makeNote(overrides: Partial<PersistedReviewNote> = {}): PersistedReviewNote {
	return {
		id: "user:1",
		filePath: "src/example.ts",
		hunkIndex: 0,
		side: "new",
		line: 42,
		summary: "Looks good",
		author: "user",
		createdAt: "2026-06-05T12:00:00.000Z",
		...overrides,
	};
}

describe("resolveReviewNotesPath", () => {
	test("returns expected path without creating directory", () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		expect(path).toBe(join(dir, ".hunk", "review-notes.json"));
		expect(existsSync(join(dir, ".hunk"))).toBe(false);
	});
});

describe("loadPersistedReviewNotes", () => {
	test("returns empty array when file is missing", async () => {
		const dir = makeTempDir();
		const path = join(dir, ".hunk", "review-notes.json");
		const notes = await loadPersistedReviewNotes(path);
		expect(notes).toEqual([]);
	});

	test("returns empty array on malformed JSON", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		writeFileSync(path, "not json at all");
		const notes = await loadPersistedReviewNotes(path);
		expect(notes).toEqual([]);
	});

	test("returns empty array when notes is not an array", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		writeFileSync(path, JSON.stringify({ version: 1, notes: "not-an-array" }));
		const notes = await loadPersistedReviewNotes(path);
		expect(notes).toEqual([]);
	});

	test("loads valid notes", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		const note = makeNote();
		writeFileSync(path, JSON.stringify({ version: 1, notes: [note] }));

		const notes = await loadPersistedReviewNotes(path);
		expect(notes).toHaveLength(1);
		expect(notes[0]!.id).toBe("user:1");
		expect(notes[0]!.filePath).toBe("src/example.ts");
		expect(notes[0]!.summary).toBe("Looks good");
	});

	test("skips invalid notes in the array", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		const valid = makeNote();
		const invalid = { id: 123, summary: "" };
		writeFileSync(path, JSON.stringify({ version: 1, notes: [valid, invalid, null] }));

		const notes = await loadPersistedReviewNotes(path);
		expect(notes).toHaveLength(1);
	});

	test("preserves parentAnnotationId when present", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		const note = makeNote({ parentAnnotationId: "auto:abc123" });
		writeFileSync(path, JSON.stringify({ version: 1, notes: [note] }));

		const notes = await loadPersistedReviewNotes(path);
		expect(notes[0]!.parentAnnotationId).toBe("auto:abc123");
	});

	test("preserves line ranges when present", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		mkdirSync(join(dir, ".hunk"), { recursive: true });
		const note = makeNote({ newRange: [10, 20], oldRange: [5, 15] });
		writeFileSync(path, JSON.stringify({ version: 1, notes: [note] }));

		const notes = await loadPersistedReviewNotes(path);
		expect(notes[0]!.newRange).toEqual([10, 20]);
		expect(notes[0]!.oldRange).toEqual([5, 15]);
	});
});

describe("savePersistedReviewNotes", () => {
	test("round-trips notes through save and load", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);
		const notes = [
			makeNote({ id: "user:1", summary: "First note" }),
			makeNote({ id: "user:2", summary: "Reply", parentAnnotationId: "auto:xyz" }),
		];

		savePersistedReviewNotes(path, notes);
		const loaded = await loadPersistedReviewNotes(path);

		expect(loaded).toHaveLength(2);
		expect(loaded[0]!.summary).toBe("First note");
		expect(loaded[1]!.summary).toBe("Reply");
		expect(loaded[1]!.parentAnnotationId).toBe("auto:xyz");
	});

	test("creates .hunk directory if missing", () => {
		const dir = makeTempDir();
		const path = join(dir, ".hunk", "review-notes.json");
		savePersistedReviewNotes(path, [makeNote()]);
		expect(existsSync(path)).toBe(true);
	});

	test("overwrites existing file", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);

		savePersistedReviewNotes(path, [makeNote({ id: "user:1" })]);
		savePersistedReviewNotes(path, [makeNote({ id: "user:2" })]);

		const loaded = await loadPersistedReviewNotes(path);
		expect(loaded).toHaveLength(1);
		expect(loaded[0]!.id).toBe("user:2");
	});

	test("writes empty array cleanly", async () => {
		const dir = makeTempDir();
		const path = resolveReviewNotesPath(dir);

		savePersistedReviewNotes(path, [makeNote()]);
		savePersistedReviewNotes(path, []);

		const loaded = await loadPersistedReviewNotes(path);
		expect(loaded).toEqual([]);
	});
});
