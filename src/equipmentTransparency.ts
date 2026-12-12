/**
 * Some providers paint a pale checkerboard into the PNG despite a transparent
 * background request. Only remove a light, neutral area connected to the edge.
 * Never replace the original bytes if the silhouette cannot be isolated.
 */
export function inspectBackground(pixels: Uint8ClampedArray, width: number, height: number): 'transparent' | 'cleaned' | 'unknown' {
	const count = width * height;
	if (width < 8 || height < 8 || pixels.length !== count * 4) return 'unknown';
	const pale = (i: number) => {
		const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
		const min = Math.min(r, g, b);
		return min >= 222 && Math.max(r, g, b) - min <= 14;
	};
	let clear = 0, light = 0, visible = 0;
	const borderSize = 2 * (width + height) - 4;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const offset = (y * width + x) * 4;
			if (pixels[offset + 3]! > 128) visible++;
			if (x && y && x < width - 1 && y < height - 1) continue;
			if (pixels[offset + 3]! < 10) clear++;
			else if (pale(offset)) light++;
		}
	}
	if (visible < count * .005) return 'unknown';
	if (clear >= borderSize * .95) return 'transparent';
	if (light < borderSize * .99) return 'unknown';

	const seen = new Uint8Array(count);
	const queue = new Uint32Array(count);
	let tail = 0;
	function visit(n: number) {
		if (seen[n]) return;
		seen[n] = 1;
		if (pale(n * 4)) queue[tail++] = n;
	}
	for (let x = 0; x < width; x++) { visit(x); visit(count - width + x); }
	for (let y = 1; y < height - 1; y++) { visit(y * width); visit((y + 1) * width - 1); }
	for (let head = 0; head < tail; head++) {
		const n = queue[head]!;
		if (n % width) visit(n - 1);
		if (n % width < width - 1) visit(n + 1);
		if (n >= width) visit(n - width);
		if (n + width < count) visit(n + width);
	}
	if (tail < count * .05 || tail > count * .96) return 'unknown';
	for (let n = 0; n < tail; n++) pixels[queue[n]! * 4 + 3] = 0;
	return 'cleaned';
}

export async function transparentPng(original: ArrayBuffer): Promise<ArrayBuffer | null> {
	const bitmap = await createImageBitmap(new Blob([original], { type: 'image/png' }));
	try {
		const { width, height } = bitmap;
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(bitmap, 0, 0);
		const frame = ctx.getImageData(0, 0, width, height);
		const result = inspectBackground(frame.data, width, height);
		if (result === 'transparent') return original;
		if (result === 'unknown') return null;
		ctx.putImageData(frame, 0, 0);
		return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
	} finally { bitmap.close(); }
}
