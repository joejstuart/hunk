import { useCallback, useEffect, useRef, useState } from "react";
import { resolveConfiguredCliInput } from "../core/config";
import { loadAppBootstrap } from "../core/loaders";
import {
	loadPersistedReviewNotes,
	savePersistedReviewNotes,
	type PersistedReviewNote,
} from "../core/reviewNotes";
import { resolveRuntimeCliInput } from "../core/terminal";
import type { AppBootstrap, CliInput } from "../core/types";
import type { UpdateNotice } from "../core/updateNotice";
import {
	createInitialSessionSnapshot,
	updateSessionRegistration,
} from "../hunk-session/sessionRegistration";
import {
	createSessionReloadBounds,
	validateSessionReloadWithinBounds,
} from "../hunk-session/sessionFileBounds";
import type { HunkSessionBrokerClient } from "../hunk-session/types";
import { App } from "./App";
import { useStartupUpdateNotice } from "./hooks/useStartupUpdateNotice";
import type { UserReviewNote } from "./hooks/useReviewController";

/** Keep one live Hunk app mounted while allowing daemon-driven session reloads. */
export function AppHost({
	bootstrap,
	hostClient,
	onQuit = () => process.exit(0),
	startupNoticeResolver,
}: {
	bootstrap: AppBootstrap;
	hostClient?: HunkSessionBrokerClient;
	onQuit?: () => void;
	startupNoticeResolver?: () => Promise<UpdateNotice | null>;
}) {
	const [activeBootstrap, setActiveBootstrap] = useState(bootstrap);
	const [appVersion, setAppVersion] = useState(0);
	const [sessionFileBounds] = useState(() =>
		createSessionReloadBounds(bootstrap, {
			cwd: hostClient?.getRegistration().cwd,
		}),
	);
	const startupNoticeText = useStartupUpdateNotice({
		enabled: !bootstrap.input.options.pager,
		resolver: startupNoticeResolver,
	});

	/** Load persisted user notes from .hunk/review-notes.json and map them to file IDs. */
	const [initialUserNotes, setInitialUserNotes] = useState<Record<string, UserReviewNote[]>>({});
	const [notesLoaded, setNotesLoaded] = useState(false);
	const reviewNotesPathRef = useRef(activeBootstrap.reviewNotesPath);
	reviewNotesPathRef.current = activeBootstrap.reviewNotesPath;

	useEffect(() => {
		const notesPath = bootstrap.reviewNotesPath;
		if (!notesPath) {
			setNotesLoaded(true);
			return;
		}

		void loadPersistedReviewNotes(notesPath).then((persisted) => {
			const byFileId: Record<string, UserReviewNote[]> = {};

			for (const note of persisted) {
				const file = bootstrap.changeset.files.find((f) => f.path === note.filePath);
				if (!file) {
					continue;
				}
				const userNote: UserReviewNote = {
					id: note.id,
					source: "user",
					filePath: note.filePath,
					hunkIndex: note.hunkIndex,
					side: note.side,
					line: note.line,
					oldRange: note.oldRange,
					newRange: note.newRange,
					summary: note.summary,
					author: note.author,
					createdAt: note.createdAt,
					editable: true,
					parentAnnotationId: note.parentAnnotationId,
				};
				byFileId[file.id] = [...(byFileId[file.id] ?? []), userNote];
			}

			setInitialUserNotes(byFileId);
			setNotesLoaded(true);
		});
	}, [bootstrap]);

	/** Persist user notes to .hunk/review-notes.json on every save or removal. */
	const onPersistNotes = useCallback((allNotes: UserReviewNote[]) => {
		const notesPath = reviewNotesPathRef.current;
		if (!notesPath) {
			return;
		}
		const persisted: PersistedReviewNote[] = allNotes.map((note) => ({
			id: note.id,
			filePath: note.filePath,
			hunkIndex: note.hunkIndex,
			side: note.side,
			line: note.line,
			oldRange: note.oldRange,
			newRange: note.newRange,
			summary: note.summary,
			author: note.author,
			createdAt: note.createdAt,
			parentAnnotationId: note.parentAnnotationId,
		}));
		savePersistedReviewNotes(notesPath, persisted);
	}, []);

	const reloadSession = useCallback(
		async (nextInput: CliInput, options?: { resetApp?: boolean; sourcePath?: string }) => {
			// Re-run the same startup normalization pipeline used on first launch so reloads honor
			// runtime defaults and config layering instead of assuming `nextInput` is already final.
			// `sourcePath` matters for daemon-driven reloads that ask Hunk to reopen content from a
			// different working directory than the process originally started in.
			const runtimeInput = resolveRuntimeCliInput(nextInput);
			const { cwd } = validateSessionReloadWithinBounds(sessionFileBounds, runtimeInput, {
				sourcePath: options?.sourcePath,
			});
			const configured = resolveConfiguredCliInput(runtimeInput, { cwd });
			const nextBootstrap = await loadAppBootstrap(configured.input, {
				cwd,
				customTheme: configured.customTheme,
			});
			const nextSnapshot = createInitialSessionSnapshot(nextBootstrap);

			let sessionId = "local-session";
			if (hostClient) {
				// Keep the daemon-facing session registration in sync with whatever the UI is about to
				// show. Replacing both registration and snapshot here means external session commands see
				// the new source, title, and selection baseline immediately after reload.
				const nextRegistration = updateSessionRegistration(
					hostClient.getRegistration(),
					nextBootstrap,
				);
				sessionId = nextRegistration.sessionId;
				hostClient.replaceSession(nextRegistration, nextSnapshot);
			}

			setActiveBootstrap(nextBootstrap);
			if (options?.resetApp !== false) {
				// Bumping the key forces a full App remount. Callers that pass `resetApp: false` get a
				// soft reload that preserves in-memory UI state like selection, filter text, and pane size.
				setAppVersion((current) => current + 1);
			}

			return {
				sessionId,
				inputKind: nextBootstrap.input.kind,
				title: nextBootstrap.changeset.title,
				sourceLabel: nextBootstrap.changeset.sourceLabel,
				fileCount: nextBootstrap.changeset.files.length,
				selectedFilePath: nextSnapshot.state.selectedFilePath,
				selectedHunkIndex: nextSnapshot.state.selectedHunkIndex,
			};
		},
		[hostClient, sessionFileBounds],
	);

	if (!notesLoaded) {
		return null;
	}

	return (
		<App
			key={appVersion}
			bootstrap={activeBootstrap}
			hostClient={hostClient}
			initialUserNotes={initialUserNotes}
			noticeText={startupNoticeText}
			onPersistNotes={onPersistNotes}
			onQuit={onQuit}
			onReloadSession={reloadSession}
		/>
	);
}
