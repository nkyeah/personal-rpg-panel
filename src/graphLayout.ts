export interface ScopeLayout {
	positions: Record<string, { x: number; y: number }>;
	pinnedIds: string[];
}

export interface GraphLayout extends ScopeLayout {
	version: number;
	updatedAt: string;
	scopes: Record<string, ScopeLayout>;
}

export function emptyLayout(): GraphLayout {
	return { version: 3, updatedAt: new Date().toISOString(), positions: {}, pinnedIds: [], scopes: {} };
}

/** Snapshot data before queuing writes; tolerate v1/v2 and malformed optional fields. */
export function normalizeLayout(value: Partial<GraphLayout> | null): GraphLayout {
	if (!value || typeof value !== 'object') return emptyLayout();
	const scopes: Record<string, ScopeLayout> = {};
	for (const [key, scope] of Object.entries(value.scopes ?? {})) {
		if (key.startsWith('node:') && scope && typeof scope === 'object') scopes[key] = normalizeScope(scope);
	}
	return { version: 3, updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(), ...normalizeScope(value), scopes };
}

function normalizeScope(value: Partial<ScopeLayout>): ScopeLayout {
	const positions = Object.fromEntries(Object.entries(value.positions ?? {})
		.filter(([, point]) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
		.map(([id, point]) => [id, { x: point.x, y: point.y }]));
	const pinnedIds = Array.isArray(value.pinnedIds) ? value.pinnedIds.filter((id): id is string => typeof id === 'string' && Object.prototype.hasOwnProperty.call(positions, id)) : [];
	return { positions, pinnedIds };
}
