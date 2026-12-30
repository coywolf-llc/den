import { BytesWrapper, CidLinkWrapper } from "@atcute/cbor";
import { isPictureCid } from "./member-media-store";
import type { MediaFile } from "./member-media-storage";

export type Picture = Omit<MediaFile, "incarnation">;
type ObjectValue = Record<string, unknown>;
function invalid(): never {
	throw new Error("InvalidRecord");
}
function object(value: unknown): ObjectValue {
	if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
	return value as ObjectValue;
}

// Inspect the JSON before jsonToLex can turn an envelope into a CID or
// discard fields. Only skip a subtree once its entire shape has been checked.
export function recordPictures(
	collection: string,
	value: unknown,
	decoded = false,
) {
	const record = object(value);
	if (record.$type !== collection) invalid();
	const pictures = new Map<string, Picture>();
	const accepted = new Set<object>();
	function picture(value: unknown) {
		const blob = object(value);
		const ref = object(blob.ref);
		const cid = ref.$link;
		const mime = blob.mimeType,
			size = blob.size;
		// The installed image, thumbnail, avatar and banner lexicons all
		// cap a blob at 1 MB, independently of the private upload ceiling.
		if (
			blob.$type !== "blob" ||
			Object.keys(blob).length !== 4 ||
			(decoded
				? !(ref instanceof CidLinkWrapper)
				: Object.keys(ref).length !== 1) ||
			!isPictureCid(cid) ||
			(mime !== "image/jpeg" && mime !== "image/png") ||
			typeof size !== "number" ||
			!Number.isInteger(size) ||
			size <= 0 ||
			size > 1_000_000
		)
			invalid();
		const prior = pictures.get(cid);
		if (prior && (prior.size !== size || prior.mime !== mime)) invalid();
		accepted.add(blob);
		pictures.set(cid, { cid, size, mime });
	}
	if (
		[
			"app.bsky.actor.profile",
			"app.bsky.feed.generator",
			"app.bsky.graph.list",
		].includes(collection) &&
		"avatar" in record
	)
		picture(record.avatar);
	if (collection === "app.bsky.actor.profile" && "banner" in record)
		picture(record.banner);
	const post = collection === "app.bsky.feed.post";
	if (
		(post || collection === "app.bsky.actor.status") &&
		record.embed !== undefined
	) {
		let embed = object(record.embed);
		if (post && embed.$type === "app.bsky.embed.recordWithMedia") {
			object(embed.record);
			embed = object(embed.media);
		}
		if (post && embed.$type === "app.bsky.embed.images") {
			if (!Array.isArray(embed.images) || embed.images.length > 4) invalid();
			for (const item of embed.images) {
				const image = object(item);
				if (
					typeof image.alt !== "string" ||
					(image.$type !== undefined &&
						image.$type !== "app.bsky.embed.images#image")
				)
					invalid();
				picture(image.image);
			}
		} else if (embed.$type === "app.bsky.embed.external") {
			const card = object(embed.external);
			if (
				card.$type !== undefined &&
				card.$type !== "app.bsky.embed.external#external"
			)
				invalid();
			if ("thumb" in card) picture(card.thumb);
		}
	}
	// Unknown lexicons and extra fields are open data, never extra blob slots.
	const stack: unknown[] = [record];
	while (stack.length) {
		const item = stack.pop();
		if (typeof item === "string" && /^bafkrei[a-z2-7]{52}$/.test(item))
			invalid();
		if (
			!item ||
			typeof item !== "object" ||
			accepted.delete(item) ||
			(decoded && item instanceof BytesWrapper)
		)
			continue;
		if (
			("$type" in item && item.$type === "blob") ||
			"$link" in item ||
			"mimeType" in item ||
			("ref" in item && "size" in item)
		)
			invalid();
		for (const child of Object.values(item)) stack.push(child);
	}
	return pictures;
}
