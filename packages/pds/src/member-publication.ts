import { permissionsFor } from "@coywolf/den-oauth-provider";
import type { MediaFile } from "./member-media-storage";
import {
	grace,
	mediaHead,
	type MediaGrant,
	type MemberMediaStore,
} from "./member-media-store";
import type { Picture } from "./member-references";

type Stage = { intent: string; expires: number };
type Source = { file: MediaFile; stage?: Stage; consume: boolean };
export type Replacement = {
	recordCid: string | null;
	pictures: Map<string, Picture>;
};

function source(sql: SqlStorage, picture: Picture, intent?: string): Source {
	const { cid, size, mime } = picture;
	const [file] = sql
		.exec<MediaFile & { state: string }>(
			`
		SELECT cid,size,mime,incarnation,state FROM member_file WHERE cid=?`,
			cid,
		)
		.toArray();
	if (!file) throw new Error("MediaNotFound");
	if (file.state !== "ready") throw new Error("MediaUnavailable");
	if (file.size !== size || file.mime !== mime)
		throw new Error("InvalidRecord");
	const live = sql
		.exec(
			"SELECT 1 FROM record_blob WHERE blobCid=? AND visible=1 LIMIT 1",
			cid,
		)
		.toArray().length;
	if (live) return { file, consume: false };

	// A single stage is unambiguous. With several independent drafts the
	// host can identify its attachment. Otherwise leave their leases intact.
	const stages = sql
		.exec<Stage>(
			`SELECT intent,expires FROM member_stage
		WHERE cid=? AND expires>? AND (? IS NULL OR intent=?) ORDER BY expires,intent LIMIT 2`,
			cid,
			Date.now(),
			intent ?? null,
			intent ?? null,
		)
		.toArray();
	const stage = stages[0];
	if (!stage) throw new Error("MediaStageExpired");
	return { file, stage, consume: stages.length === 1 };
}

export function beginPublication(
	sql: SqlStorage,
	ledger: MemberMediaStore,
	grant: MediaGrant,
) {
	const check = () => {
		const error = ledger.authority(grant);
		if (error) throw new Error(error);
		const state = mediaHead(sql);
		if (!state) throw new Error("MediaClosed");
		return state;
	};
	const snapshot = check();
	const sources = new Map<string, Source>();
	const images = permissionsFor(
		grant.scope
			.split(" ")
			.filter((s) => s.startsWith("blob:") || s.startsWith("blob?"))
			.join(" "),
	);
	return {
		...snapshot,
		require(picture: Picture, intent?: string) {
			const { cid, size, mime } = picture;
			if (!images.allowsBlob({ mime })) throw new Error("InsufficientScope");
			const prior = sources.get(cid);
			if (prior) {
				if (prior.file.size !== size || prior.file.mime !== mime)
					throw new Error("InvalidRecord");
			} else sources.set(cid, source(sql, picture, intent));
		},
		privateFiles() {
			return Array.from(sources.values())
				.filter((s) => s.stage)
				.map((s) => s.file);
		},
		// Called only inside the synchronous commit, before changing any rows.
		confirm() {
			const current = check();
			if (
				current.head !== snapshot.head ||
				current.rev !== snapshot.rev ||
				current.generation !== snapshot.generation
			)
				throw new Error("InvalidSwap");
			for (const { file, stage } of sources.values()) {
				const next = source(sql, file, stage?.intent);
				if (
					next.file.incarnation !== file.incarnation ||
					next.stage?.intent !== stage?.intent ||
					next.stage?.expires !== stage?.expires
				)
					throw new Error("MediaConflict");
			}
		},
		replace(records: Map<string, Replacement>) {
			const removed = new Set<string>(),
				published = new Set<string>();
			for (const [uri, { recordCid, pictures }] of records) {
				for (const row of sql.exec<{ blobCid: string }>(
					"DELETE FROM record_blob WHERE recordUri=? RETURNING blobCid",
					uri,
				))
					removed.add(row.blobCid);
				for (const { cid, size, mime } of pictures.values()) {
					sql.exec(
						`INSERT INTO record_blob(recordUri,blobCid,recordCid,declaredSize,declaredMime,visible)
						VALUES(?,?,?,?,?,1)`,
						uri,
						cid,
						recordCid,
						size,
						mime,
					);
					published.add(cid);
				}
			}
			for (const cid of published) {
				const { consume, stage } = sources.get(cid)!;
				if (consume && stage)
					sql.exec(
						"DELETE FROM member_stage WHERE cid=? AND intent=?",
						cid,
						stage.intent,
					);
				sql.exec("UPDATE member_file SET due=NULL WHERE cid=?", cid);
			}
			for (const cid of removed) {
				if (published.has(cid)) continue;
				sql.exec(
					`UPDATE member_file SET due=max(?,coalesce((SELECT max(expires) FROM member_stage WHERE cid=?),0))+?
					WHERE cid=? AND NOT EXISTS(SELECT 1 FROM record_blob WHERE blobCid=?)`,
					Date.now(),
					cid,
					grace,
					cid,
					cid,
				);
			}
		},
	};
}
