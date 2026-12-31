// Structural checks for approved derivatives. Do not decode a compressed
// picture into a potentially much larger raster in the Worker.
export function pictureType(bytes: Uint8Array, maxPixels: number) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	if (bytes.length < 24) return null;
	if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a)
		return png(bytes, view, maxPixels) ? "image/png" : null;
	if (view.getUint16(0) === 0xffd8)
		return jpeg(bytes, view, maxPixels) ? "image/jpeg" : null;
	return null;
}

const crc = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
	return n;
});

function png(bytes: Uint8Array, view: DataView, maxPixels: number) {
	let data = 0,
		palette = false;
	let color = -1,
		depth = 0;
	for (let p = 8; p + 12 <= bytes.length; ) {
		const size = view.getUint32(p);
		const end = p + 8 + size;
		if (end + 4 > bytes.length) return false;
		let hash = 0xffffffff;
		for (let i = p + 4; i < end; i++)
			hash = (hash >>> 8) ^ crc[(hash ^ bytes[i]!) & 255]!;
		if (~hash >>> 0 !== view.getUint32(end)) return false;
		const type = view.getUint32(p + 4);
		if (p === 8) {
			if (type !== 0x49484452 || size !== 13) return false; // IHDR
			const pixels = view.getUint32(p + 8) * view.getUint32(p + 12);
			depth = bytes[p + 16]!;
			color = bytes[p + 17]!;
			if (
				!pixels ||
				pixels > maxPixels ||
				![0, 2, 3, 4, 6].includes(color) ||
				!(
					color === 3 ? [1, 2, 4, 8] : color === 0 ? [1, 2, 4, 8, 16] : [8, 16]
				).includes(depth) ||
				bytes[p + 18] ||
				bytes[p + 19] ||
				bytes[p + 20]
			)
				return false;
		} else if (type === 0x504c5445) {
			// PLTE
			if (
				data ||
				palette ||
				color !== 3 ||
				!size ||
				size % 3 ||
				size > 3 * (1 << depth)
			)
				return false;
			palette = true;
		} else if (type === 0x49444154) {
			// IDAT
			if (!data) {
				if (
					(color === 3 && !palette) ||
					size < 2 ||
					(bytes[p + 8]! & 15) !== 8 ||
					bytes[p + 8]! > 0x78 ||
					bytes[p + 9]! & 32 ||
					view.getUint16(p + 8) % 31
				)
					return false;
			}
			data += size;
		} else if (type === 0x49454e44) {
			// IEND
			return data >= 8 && !size && end + 4 === bytes.length;
		} else if (
			data ||
			!(
				(type === 0x73524742 && size === 1 && bytes[p + 8]! <= 3) ||
				(type === 0x70485973 && size === 9 && bytes[p + 16]! <= 1)
			)
		)
			return false; // sRGB, pHYs only. No text, EXIF or APNG.
		p = end + 4;
	}
	return false;
}

// Baseline Huffman JPEG with one frame and one interleaved scan. Permit
// JFIF without thumbnails, reject EXIF, comments and trailing containers.
// Safari's canvas restarts the scan after each row of blocks. Permit that
// with the declared interval, in order, and with no restart left over.
function jpeg(bytes: Uint8Array, view: DataView, maxPixels: number) {
	let components = 0,
		quant = 0,
		dc = 0,
		ac = 0,
		units = 0,
		interval = 0;
	const channels = new Map<number, number>();
	for (let p = 2; p + 4 <= bytes.length; ) {
		if (bytes[p] !== 255) return false;
		const marker = bytes[p + 1],
			size = view.getUint16(p + 2);
		const end = p + 2 + size;
		if (size < 2 || end > bytes.length) return false;
		let i = p + 4;
		if (marker === 0xe0) {
			if (
				p !== 2 ||
				size !== 16 ||
				view.getUint32(i) !== 0x4a464946 ||
				bytes[i + 4] ||
				view.getUint16(end - 2)
			)
				return false;
		} else if (marker === 0xdb) {
			while (i < end) {
				const table = bytes[i++]!;
				if (table > 3 || i + 64 > end) return false;
				quant |= 1 << table;
				i += 64;
			}
		} else if (marker === 0xc4) {
			while (i < end) {
				const table = bytes[i++]!;
				if (table & 0xec || i + 16 > end) return false;
				if (table & 16) ac |= 1 << (table & 3);
				else dc |= 1 << table;
				let symbols = 0;
				for (let j = 0; j < 16; j++) symbols += bytes[i++]!;
				if (!symbols || symbols > 256 || i + symbols > end) return false;
				i += symbols;
			}
		} else if (marker === 0xc0) {
			if (components || size < 11 || bytes[i] !== 8) return false;
			const height = view.getUint16(i + 1),
				width = view.getUint16(i + 3);
			const pixels = height * width;
			components = bytes[i + 5]!;
			if (
				!pixels ||
				pixels > maxPixels ||
				![1, 3].includes(components) ||
				size !== 8 + 3 * components
			)
				return false;
			let across = 1,
				down = 1;
			for (i += 6; i < end; i += 3) {
				if (
					channels.has(bytes[i]!) ||
					![0x11, 0x12, 0x21, 0x22].includes(bytes[i + 1]!) ||
					bytes[i + 2]! > 3
				)
					return false;
				channels.set(bytes[i]!, bytes[i + 2]!);
				across = Math.max(across, bytes[i + 1]! >> 4);
				down = Math.max(down, bytes[i + 1]! & 15);
			}
			// A scan with one component is not interleaved. Its unit is a block.
			if (components === 1) across = down = 1;
			units = Math.ceil(width / (8 * across)) * Math.ceil(height / (8 * down));
		} else if (marker === 0xdd) {
			if (interval || size !== 4) return false;
			interval = view.getUint16(i);
			if (!interval) return false;
		} else if (marker === 0xda) {
			if (
				!components ||
				bytes[i++] !== components ||
				size !== 6 + 2 * components ||
				view.getUint16(end - 3) !== 63 ||
				bytes[end - 1]
			)
				return false;
			for (; i < end - 3; i += 2) {
				const channel = bytes[i]!,
					table = bytes[i + 1]!;
				if (
					!channels.has(channel) ||
					!(quant & (1 << channels.get(channel)!)) ||
					!(dc & (1 << (table >> 4))) ||
					!(ac & (1 << (table & 15)))
				)
					return false;
				channels.delete(channel);
			}
			const restarts = interval ? Math.ceil(units / interval) - 1 : 0;
			for (let seen = 0, start = (i = end); i < bytes.length; i++) {
				if (bytes[i] !== 255) continue;
				if (bytes[++i] === 0) continue;
				// Each part of the scan holds data.
				if (i <= start + 1) return false;
				if (seen < restarts && bytes[i] === 0xd0 + (seen & 7)) {
					seen++;
					start = i + 1;
					continue;
				}
				return bytes[i] === 0xd9 && i === bytes.length - 1 && seen === restarts;
			}
			return false;
		} else return false;
		p = end;
	}
	return false;
}
