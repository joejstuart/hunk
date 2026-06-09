import type { DiffFile } from "../../core/types";
import { hunkLineRange } from "../../core/liveComments";
import {
	annotationAnchor,
	annotationOverlapsHunk,
	getAnnotatedHunkIndices,
} from "./agentAnnotations";

export interface HunkCursor {
	fileId: string;
	hunkIndex: number;
}

export interface NoteCursor {
	fileId: string;
	hunkIndex: number;
	annotationId: string;
}

/** Flatten the visible files into one review-stream hunk cursor list. */
export function buildHunkCursors(files: DiffFile[]): HunkCursor[] {
	return files.flatMap((file) =>
		file.metadata.hunks.map((_, hunkIndex) => ({ fileId: file.id, hunkIndex })),
	);
}

/** Flatten only the annotated hunks into a cursor list for comment navigation. */
export function buildAnnotatedHunkCursors(files: DiffFile[]): HunkCursor[] {
	return files.flatMap((file) => {
		const annotated = getAnnotatedHunkIndices(file);
		return file.metadata.hunks
			.map((_, hunkIndex) => ({ fileId: file.id, hunkIndex }))
			.filter((cursor) => annotated.has(cursor.hunkIndex));
	});
}

/** Move forward or backward through the review-stream hunk cursor list. */
export function findNextHunkCursor(
	cursors: HunkCursor[],
	currentFileId: string | undefined,
	currentHunkIndex: number,
	delta: number,
	streamCursors: HunkCursor[] = cursors,
): HunkCursor | null {
	if (cursors.length === 0) {
		return null;
	}

	const currentIndex = cursors.findIndex(
		(cursor) => cursor.fileId === currentFileId && cursor.hunkIndex === currentHunkIndex,
	);
	const nextIndex =
		currentIndex >= 0
			? Math.min(Math.max(currentIndex + delta, 0), cursors.length - 1)
			: findNearestCursorIndex(cursors, streamCursors, currentFileId, currentHunkIndex, delta);

	return cursors[nextIndex] ?? null;
}

/** Resolve relative movement when the current hunk is not in the target cursor subset. */
function findNearestCursorIndex(
	cursors: HunkCursor[],
	streamCursors: HunkCursor[],
	currentFileId: string | undefined,
	currentHunkIndex: number,
	delta: number,
) {
	if (!currentFileId) {
		return delta >= 0 ? 0 : cursors.length - 1;
	}

	const currentStreamIndex = streamCursors.findIndex(
		(cursor) => cursor.fileId === currentFileId && cursor.hunkIndex === currentHunkIndex,
	);
	if (currentStreamIndex < 0) {
		return delta >= 0 ? 0 : cursors.length - 1;
	}

	const streamIndexByCursor = new Map(
		streamCursors.map((cursor, index) => [`${cursor.fileId}\0${cursor.hunkIndex}`, index] as const),
	);
	const cursorStreamIndex = (cursor: HunkCursor) =>
		streamIndexByCursor.get(`${cursor.fileId}\0${cursor.hunkIndex}`) ?? -1;
	const indexedCursors = cursors
		.map((cursor, index) => ({ index, streamIndex: cursorStreamIndex(cursor) }))
		.filter(({ streamIndex }) => streamIndex >= 0);

	if (indexedCursors.length === 0) {
		return delta >= 0 ? 0 : cursors.length - 1;
	}

	// Comment navigation is non-cyclic like normal hunk navigation, so positions outside
	// the annotated span clamp to the nearest annotated edge instead of wrapping.
	if (delta >= 0) {
		const nextCursor = indexedCursors.find(({ streamIndex }) => streamIndex > currentStreamIndex);
		return nextCursor?.index ?? indexedCursors[indexedCursors.length - 1]!.index;
	}

	for (let index = indexedCursors.length - 1; index >= 0; index -= 1) {
		const indexedCursor = indexedCursors[index]!;
		if (indexedCursor.streamIndex < currentStreamIndex) {
			return indexedCursor.index;
		}
	}

	return indexedCursors[0]!.index;
}

/**
 * Flatten all individual annotations into a note cursor list for per-note navigation.
 * Each annotation appears once at its rendered anchor hunk, ordered by the visual
 * position a reader sees in the review stream.
 */
export function buildNoteCursors(files: DiffFile[]): NoteCursor[] {
	const cursors: NoteCursor[] = [];
	const seen = new Set<string>();

	for (const file of files) {
		const fileCursors = (file.agent?.annotations ?? [])
			.map((annotation, annotationIndex) => {
				const annotationId = `annotation:${file.id}:${annotation.id ?? annotationIndex}`;
				const placement = resolveNoteCursorPlacement(file, annotation);
				return placement
					? {
							...placement,
							annotationId,
							annotationIndex,
						}
					: null;
			})
			.filter((cursor): cursor is NoteCursorPlacement => cursor !== null)
			.sort(compareNoteCursorPlacements);

		for (const cursor of fileCursors) {
			if (seen.has(cursor.annotationId)) {
				continue;
			}

			seen.add(cursor.annotationId);
			cursors.push({
				fileId: cursor.fileId,
				hunkIndex: cursor.hunkIndex,
				annotationId: cursor.annotationId,
			});
		}
	}

	return cursors;
}

interface NoteCursorPlacement extends NoteCursor {
	annotationIndex: number;
	anchorOffset: number;
}

/** Resolve the hunk and hunk-relative anchor offset for one note cursor. */
function resolveNoteCursorPlacement(
	file: DiffFile,
	annotation: NonNullable<DiffFile["agent"]>["annotations"][number],
): Omit<NoteCursorPlacement, "annotationId" | "annotationIndex"> | null {
	const anchor = annotationAnchor(annotation);
	if (anchor) {
		for (let hunkIndex = 0; hunkIndex < file.metadata.hunks.length; hunkIndex++) {
			const ranges = hunkLineRange(file.metadata.hunks[hunkIndex]!);
			const range = anchor.side === "new" ? ranges.newRange : ranges.oldRange;
			if (anchor.lineNumber >= range[0] && anchor.lineNumber <= range[1]) {
				return {
					fileId: file.id,
					hunkIndex,
					anchorOffset: anchor.lineNumber - range[0],
				};
			}
		}
	}

	for (let hunkIndex = 0; hunkIndex < file.metadata.hunks.length; hunkIndex++) {
		const hunk = file.metadata.hunks[hunkIndex]!;
		if (annotationOverlapsHunk(annotation, hunk)) {
			return {
				fileId: file.id,
				hunkIndex,
				anchorOffset: 0,
			};
		}
	}

	return file.metadata.hunks.length > 0
		? {
				fileId: file.id,
				hunkIndex: 0,
				anchorOffset: 0,
			}
		: null;
}

/** Sort note cursors in the same top-to-bottom stream order as rendered inline notes. */
function compareNoteCursorPlacements(a: NoteCursorPlacement, b: NoteCursorPlacement) {
	return (
		a.hunkIndex - b.hunkIndex ||
		a.anchorOffset - b.anchorOffset ||
		a.annotationIndex - b.annotationIndex
	);
}

/** Move forward or backward through the note cursor list. */
export function findNextNoteCursor(
	noteCursors: NoteCursor[],
	currentFileId: string | undefined,
	currentHunkIndex: number,
	currentAnnotationId: string | null,
	delta: number,
	streamCursors: HunkCursor[],
): NoteCursor | null {
	if (noteCursors.length === 0) {
		return null;
	}

	if (currentAnnotationId) {
		const currentIndex = noteCursors.findIndex((c) => c.annotationId === currentAnnotationId);
		if (currentIndex >= 0) {
			const nextIndex = Math.min(Math.max(currentIndex + delta, 0), noteCursors.length - 1);
			return noteCursors[nextIndex] ?? null;
		}
	}

	return findNearestNoteCursor(noteCursors, streamCursors, currentFileId, currentHunkIndex, delta);
}

/** Resolve relative note movement when the current position is not on an annotated note. */
function findNearestNoteCursor(
	noteCursors: NoteCursor[],
	streamCursors: HunkCursor[],
	currentFileId: string | undefined,
	currentHunkIndex: number,
	delta: number,
): NoteCursor | null {
	if (!currentFileId) {
		return delta >= 0 ? (noteCursors[0] ?? null) : (noteCursors[noteCursors.length - 1] ?? null);
	}

	const currentStreamIndex = streamCursors.findIndex(
		(cursor) => cursor.fileId === currentFileId && cursor.hunkIndex === currentHunkIndex,
	);
	if (currentStreamIndex < 0) {
		return delta >= 0 ? (noteCursors[0] ?? null) : (noteCursors[noteCursors.length - 1] ?? null);
	}

	const streamIndexByCursor = new Map(
		streamCursors.map((cursor, index) => [`${cursor.fileId}\0${cursor.hunkIndex}`, index] as const),
	);
	const noteStreamIndex = (cursor: NoteCursor) =>
		streamIndexByCursor.get(`${cursor.fileId}\0${cursor.hunkIndex}`) ?? -1;
	const indexedNotes = noteCursors
		.map((cursor, index) => ({ index, streamIndex: noteStreamIndex(cursor) }))
		.filter(({ streamIndex }) => streamIndex >= 0);

	if (indexedNotes.length === 0) {
		return delta >= 0 ? (noteCursors[0] ?? null) : (noteCursors[noteCursors.length - 1] ?? null);
	}

	if (delta >= 0) {
		const nextNote = indexedNotes.find(({ streamIndex }) => streamIndex >= currentStreamIndex);
		const resolvedIndex = nextNote?.index ?? indexedNotes[indexedNotes.length - 1]!.index;
		return noteCursors[resolvedIndex] ?? null;
	}

	for (let index = indexedNotes.length - 1; index >= 0; index -= 1) {
		const indexedNote = indexedNotes[index]!;
		if (indexedNote.streamIndex <= currentStreamIndex) {
			return noteCursors[indexedNote.index] ?? null;
		}
	}

	return noteCursors[indexedNotes[0]!.index] ?? null;
}
