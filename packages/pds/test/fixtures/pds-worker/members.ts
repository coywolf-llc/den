import type { MemberEnv, PDSEnv } from "../../../src/index";
import {
	AccountDurableObject,
	createMemberMediaStorage,
	memberObjectId,
} from "../../../src/index";

export function slots(bindings: PDSEnv): MemberEnv[] {
	const runtime = bindings as PDSEnv & {
		TEST_MEMBERS: string;
		MEMBERS: PDSEnv["ACCOUNT"];
	};
	const rows: MemberEnv[] = JSON.parse(runtime.TEST_MEMBERS);
	return rows.map((row) => ({ ...row, ACCOUNT: runtime.MEMBERS }));
}

export class MemberTest extends AccountDurableObject {
	constructor(ctx: DurableObjectState, runtime: PDSEnv) {
		const rows = slots(runtime);
		const isolated = rows.map(evidenceMember);
		const reviewed = rows.map(reviewMember);
		const pictures = [];
		for (let i = 0; i < 35; i++) {
			const source = rows.find((row) =>
				ctx.id.equals(memberObjectId(row, "media-" + i + "-" + row.MEMBER.id)),
			);
			if (source) pictures.push(mediaMember(source, runtime.BLOBS!, i));
		}
		const matches = [
			...pictures,
			...rows,
			...rows.map(grantMember),
			...rows.map(plainMember),
			...isolated,
			...isolated.map(destination),
			...reviewed,
			...reviewed.map(destination),
		].filter((row) => ctx.id.equals(memberObjectId(row, row.MEMBER.id)));
		if (matches.length !== 1) throw new Error("Expected one directory member");
		const selected = matches[0]!;
		if (selected.MEDIA && ctx.storage.kv.get("lower"))
			selected.MEDIA.limits.maxBytes = 1;
		super(ctx, selected);
	}
}

// The publication compatibility check exercises the original unconfigured
// RPC path. Keep its stubs separate from the grant eviction fixtures.
export function plainMember(source: MemberEnv): MemberEnv {
	const id = "plain-" + source.MEMBER.id;
	const host = `${id}.invalid` as const;
	return {
		...source,
		MEMBER: { ...source.MEMBER, id },
		PDS_HOSTNAME: host,
		HANDLE: host,
		DID: `did:web:${host}`,
	};
}

export function grantMember(source: MemberEnv): MemberEnv {
	const id = "fixed-" + source.MEMBER.id;
	const host = `${id}.invalid` as const;
	return {
		...source,
		MEMBER: { ...source.MEMBER, id },
		PDS_HOSTNAME: host,
		HANDLE: host,
		DID: `did:web:${host}`,
		OAUTH_MAX_GRANT_SECONDS: source.MEMBER.id === "owner-grants" ? 3600 : 10800,
	};
}

// A second local storage object for a migration of the same synthetic DID.
export function destination(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "transfer-" + source.MEMBER.id },
	};
}

// Other test files can write to the default slots in this same worker.
export function evidenceMember(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "evidence-" + source.MEMBER.id },
	};
}

// Objects for the independent review of the transfer repairs. The evidence
// objects above keep their own state.
export function reviewMember(source: MemberEnv): MemberEnv {
	return {
		...source,
		MEMBER: { ...source.MEMBER, id: "review-" + source.MEMBER.id },
	};
}

export function mediaMember(
	source: MemberEnv,
	bucket: Pick<R2Bucket, "put" | "get" | "delete">,
	group = 0,
) {
	const id = "media-" + group + "-" + source.MEMBER.id;
	// Group 19 restores a group 18 archive into a separate object.
	const host =
		`${group === 19 ? "media-18-" + source.MEMBER.id : id}.invalid` as const;
	return {
		...source,
		MEMBER: { ...source.MEMBER, id },
		PDS_HOSTNAME: host,
		HANDLE: host,
		DID: `did:web:${host}` as const,
		...(group === 29 ? { INITIAL_ACTIVE: "false" } : {}),
		OAUTH_MAX_GRANT_SECONDS: 3600,
		MEDIA: {
			origin: "https://pictures.invalid",
			clientId: "https://client.invalid/metadata.json",
			policy: 1 as const,
			storage: createMemberMediaStorage(
				bucket,
				"private",
				memberObjectId(source, id),
			),
			limits: {
				maxFileBytes: group === 5 ? 2_000_000 : 512,
				maxPixels: group === 5 ? 2_000_000 : 16,
				maxBytes:
					group >= 7
						? 8192
						: group === 5
							? 2_000_000
							: group === 4
								? 100
								: 1024,
				maxObjects: group >= 7 ? 24 : group === 1 ? 1 : 4,
				maxStages: 4,
				collectionLimit: 1,
				...(group >= 31
					? { maxDraftSeconds: group === 34 ? 259_200 : 3600 }
					: {}),
			},
		},
	};
}
