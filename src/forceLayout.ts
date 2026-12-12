import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import type { Simulation, SimulationNodeDatum } from 'd3-force';
import type { PositionedConcept, TechnologyEdge } from './technologyGraph';

export interface ForceNode extends SimulationNodeDatum {
	id: string;
	x: number;
	y: number;
}

/** Owns only presentation coordinates. Never passes graph entities/edges to D3 for mutation. */
export class ForceLayout {
	readonly nodes: ForceNode[];
	readonly byId: Map<string, ForceNode>;
	readonly simulation: Simulation<ForceNode, undefined>;
	private paused = false;
	private disposed = false;
	private readonly pins: Set<string>;

	constructor(concepts: PositionedConcept[], edges: TechnologyEdge[], pins: string[],
		private readonly paint: () => void, private readonly settled: () => void) {
		this.pins = new Set(pins);
		this.nodes = concepts.map(({ id, x, y }) => ({ id, x, y,
			...(this.pins.has(id) ? { fx: x, fy: y } : {}) }));
		this.byId = new Map(this.nodes.map(node => [node.id, node]));
		const links = edges.filter(edge => this.byId.has(edge.source) && this.byId.has(edge.target))
			.map(({ source, target }) => ({ source, target }));
		this.simulation = forceSimulation(this.nodes).stop()
			.force('link', forceLink<ForceNode, { source: string; target: string }>(links).id(node => node.id).distance(190).strength(0.18))
			.force('charge', forceManyBody<ForceNode>().strength(-230).distanceMax(1400))
			.force('collide', forceCollide<ForceNode>(82).strength(0.9).iterations(2))
			.force('x', forceX<ForceNode>(900).strength(0.015))
			.force('y', forceY<ForceNode>(540).strength(0.02))
			.velocityDecay(0.4).alphaDecay(0.045)
			.on('tick', paint).on('end', settled);
	}

	start(paused: boolean, fresh: boolean) {
		this.paused = paused;
		if (this.disposed) return;
		if (paused) {
			// Reduced-motion users still get a force-computed initial layout, without animation.
			if (fresh) { this.simulation.tick(160); this.paint(); this.settled(); }
		} else this.simulation.alpha(fresh ? 0.8 : 0.08).restart();
	}

	pause(paused: boolean) {
		this.paused = paused;
		if (paused) { this.simulation.stop(); this.settled(); }
		else this.reheat();
	}

	private reheat() {
		if (!this.paused && !this.disposed) this.simulation.alpha(0.35).restart();
	}

	beginDrag(id: string) {
		const node = this.byId.get(id);
		if (!node) return;
		node.fx = node.x; node.fy = node.y;
		if (!this.paused) this.simulation.alphaTarget(0.12);
		this.reheat();
	}

	drag(id: string, x: number, y: number) {
		const node = this.byId.get(id);
		if (!node || !Number.isFinite(x) || !Number.isFinite(y)) return;
		node.x = node.fx = x; node.y = node.fy = y;
		node.vx = node.vy = 0;
		this.paint();
	}

	endDrag(id: string) {
		const node = this.byId.get(id);
		if (node && !this.pins.has(id)) { node.fx = null; node.fy = null; }
		this.simulation.alphaTarget(0);
		this.reheat();
		if (this.paused) this.settled();
	}

	pin(id: string, pinned: boolean) {
		const node = this.byId.get(id);
		if (pinned) this.pins.add(id); else this.pins.delete(id);
		if (node) { node.fx = pinned ? node.x : null; node.fy = pinned ? node.y : null; }
		this.reheat();
	}

	dispose() {
		this.disposed = true;
		this.simulation.stop().on('tick', null).on('end', null);
	}
}
