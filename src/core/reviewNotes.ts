import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** On-disk representation of one persisted user review note. */
export interface PersistedReviewNote {
	id: string;
	filePath: string;
	hunkIndex: number;
	side: "old" | "new";
	line: number;
	oldRange?: [number, number];
	newRange?: [number, number];
	summary: string;
	author: string;
	createdAt: string;
	parentAnnotationId?: string;
}

/** On-disk format of the review notes file. */
interface PersistedReviewNotesFile {
	version: 1;
	notes: PersistedReviewNote[];
}

const REVIEW_NOTES_FILENAME = "review-notes.json";
const HUNK_DIR = ".hunk";

/** Resolve the path to the persisted review notes file. */
export function resolveReviewNotesPath(repoRoot?: string, cwd?: string): string {
	const base = repoRoot ?? cwd ?? process.cwd();
	return join(base, HUNK_DIR, REVIEW_NOTES_FILENAME);
}

/** Validate and normalize a single persisted note from raw JSON. */
function validateNote(raw: unknown): PersistedReviewNote | null {
	if (!raw || typeof raw !== "object") {
		return null;
	}

	const note = raw as Record<string, unknown>;

	if (typeof note.id !== "string" || typeof note.filePath !== "string") {
		return null;
	}
	if (typeof note.summary !== "string" || note.summary.length === 0) {
		return null;
	}
	if (note.side !== "old" && note.side !== "new") {
		return null;
	}
	if (typeof note.line !== "number" || !Number.isInteger(note.line) || note.line < 1) {
		return null;
	}
	if (
		typeof note.hunkIndex !== "number" ||
		!Number.isInteger(note.hunkIndex) ||
		note.hunkIndex < 0
	) {
		return null;
	}

	const validateRange = (range: unknown): [number, number] | undefined => {
		if (!Array.isArray(range) || range.length !== 2) {
			return undefined;
		}
		const [start, end] = range;
		if (typeof start !== "number" || typeof end !== "number") {
			return undefined;
		}
		return [start, end];
	};

	return {
		id: note.id,
		filePath: note.filePath,
		hunkIndex: note.hunkIndex,
		side: note.side,
		line: note.line,
		oldRange: validateRange(note.oldRange),
		newRange: validateRange(note.newRange),
		summary: note.summary,
		author: typeof note.author === "string" ? note.author : "user",
		createdAt: typeof note.createdAt === "string" ? note.createdAt : new Date().toISOString(),
		parentAnnotationId:
			typeof note.parentAnnotationId === "string" ? note.parentAnnotationId : undefined,
	};
}

/** Load persisted review notes from disk. Returns an empty array on missing or corrupt files. */
export async function loadPersistedReviewNotes(notesPath: string): Promise<PersistedReviewNote[]> {
	try {
		const file = Bun.file(notesPath);
		if (!(await file.exists())) {
			return [];
		}
		const raw = await file.text();
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.notes)) {
			return [];
		}
		return parsed.notes
			.map(validateNote)
			.filter((note): note is PersistedReviewNote => note !== null);
	} catch {
		return [];
	}
}

/** Atomically write persisted review notes to disk using a temp file and rename. */
export function savePersistedReviewNotes(notesPath: string, notes: PersistedReviewNote[]): void {
	const dir = dirname(notesPath);
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}

	const content: PersistedReviewNotesFile = { version: 1, notes };
	const tmpPath = `${notesPath}.tmp.${process.pid}`;
	writeFileSync(tmpPath, JSON.stringify(content, null, 2) + "\n", "utf-8");
	renameSync(tmpPath, notesPath);
}
