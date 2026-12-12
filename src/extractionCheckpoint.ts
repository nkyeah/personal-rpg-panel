import { mapConcurrent, OutputTruncated, WorkPaused } from './requestQueue';

export interface ExtractionCheckpoint<T> {
	version: 1;
	signature: string;
	chunks: Record<string, { status: 'split' } | { status: 'done'; items: T[] }>;
}

/** Persist successful leaves before returning. Failed files never lose successful chunks. */
export async function extractWithCheckpoint<T>(
	content: string, state: ExtractionCheckpoint<T>,
	extract: (text: string, span: string) => Promise<T[]>,
	save: (state: ExtractionCheckpoint<T>) => Promise<void>, concurrency: number,
	chunkSize = 18000, minimumSize = 1000,
): Promise<T[]> {
	const visit = async (start: number, end: number, depth: number): Promise<T[]> => {
		const key = `${start}:${end}`, cached = state.chunks[key];
		if (cached?.status === 'done' && Array.isArray(cached.items)) return cached.items;
		const canSplit = end - start >= minimumSize * 2 && depth < 5;
		if (cached?.status !== 'split' || !canSplit) {
			let items: T[] | undefined;
			try { items = await extract(content.slice(start, end), key); }
			catch (error) {
				if ((error instanceof OutputTruncated || error instanceof WorkPaused) && canSplit) {
					state.chunks[key] = { status: 'split' };
					await save(state);
					if (error instanceof WorkPaused) throw error;
				} else throw error;
			}
			if (items !== undefined) {
				state.chunks[key] = { status: 'done', items };
				await save(state);
				return items;
			}
		}
		// Prefer a nearby line boundary; overlap otherwise preserves terms crossing the cut.
		const midpoint = Math.floor((start + end) / 2);
		const newline = content.lastIndexOf('\n', midpoint);
		const split = newline > start && midpoint - newline < 400 ? newline + 1 : midpoint;
		const overlap = split === midpoint ? 120 : 0;
		const left = await visit(start, Math.min(end - 1, split + overlap), depth + 1);
		const right = await visit(Math.max(start + 1, split - overlap), end, depth + 1);
		return [...left, ...right];
	};
	const spans: Array<[number, number]> = [];
	for (let start = 0; start < content.length; start += chunkSize) spans.push([start, Math.min(content.length, start + chunkSize)]);
	return (await mapConcurrent(spans, concurrency, ([start, end]) => visit(start, end, 0))).flat();
}
