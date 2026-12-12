import { axisRotation, front, fullTurn, onSphere, rotate, type Vector, type projection } from './technologySphereGeometry';

export type ProjectPoint = ReturnType<typeof projection>;
export interface SphereMark { position: Vector; emphasized: boolean; opacity: number }
export interface SphereLine { points: Vector[]; parent: boolean; emphasized: boolean }

const gridTilt = axisRotation(front, .31);
const grid: Vector[][] = [];
for (let latitude = -72; latitude <= 72; latitude += 18) {
	grid.push(Array.from({ length: 97 }, (_, step) => rotate(gridTilt, onSphere(step * fullTurn / 96, latitude * fullTurn / 360))));
}
for (let longitude = 0; longitude < 360; longitude += 20) {
	grid.push(Array.from({ length: 49 }, (_, step) => rotate(gridTilt, onSphere(longitude * fullTurn / 360, -Math.PI / 2 + step * Math.PI / 48))));
}

export function paintSphere(context: CanvasRenderingContext2D, width: number, height: number, radius: number,
	project: ProjectPoint, marks: readonly SphereMark[], lines: readonly SphereLine[], lineOpacity: number, light: boolean): void {
	const x = width / 2, y = height / 2;
	const gridColor = light ? '139,110,75' : '218,192,157';
	const ink = light ? '93,74,53' : '221,210,190';
	const accent = light ? '191,59,16' : '255,155,102';
	context.clearRect(0, 0, width, height);
	context.save();
	circle(context, x, y, radius);
	context.clip();

	context.lineWidth = .9;
	context.setLineDash([1.3, 4.6]);
	for (const visible of [false, true]) {
		context.strokeStyle = 'rgba(' + gridColor + (visible ? ',.42)' : ',.085)');
		for (const curve of grid) strokeCurve(context, project, curve, visible);
	}

	context.setLineDash([]);
	for (const mark of marks) {
		if (!mark.emphasized || !mark.opacity) continue;
		const point = project(mark.position);
		if (point.z < -.1) continue;
		circle(context, point.x, point.y, 19);
		context.strokeStyle = 'rgba(' + accent + ',.13)';
		context.lineWidth = 5;
		context.stroke();
		context.strokeStyle = 'rgba(' + accent + ',.72)';
		context.lineWidth = 1;
		context.stroke();
	}

	const density = lines.length > 30 ? .72 : 1;
	for (const front of [false, true]) {
		for (const line of lines) {
			const strength = (line.emphasized ? .94 : (line.parent ? .73 : .54) * density) * (front ? 1 : .15) * lineOpacity;
			context.lineWidth = line.emphasized ? 1.9 : line.parent ? 1.4 : 1.12;
			context.setLineDash(line.parent ? [] : [2, 4]);
			context.strokeStyle = `rgba(${line.emphasized ? accent : ink},${strength})`;
			strokeCurve(context, project, line.points, front);
		}
	}
	context.restore();

	context.save();
	context.strokeStyle = 'rgba(' + gridColor + ',.46)';
	context.lineWidth = .9;
	circle(context, x, y, radius);
	context.stroke();
	context.beginPath();
	for (let i = 0; i < 180; i++) {
		const angle = i * fullTurn / 180;
		const dx = Math.cos(angle), dy = Math.sin(angle);
		const end = radius + (i % 15 === 0 ? 13 : i % 5 === 0 ? 9 : 6);
		context.moveTo(x + dx * (radius + 3), y + dy * (radius + 3));
		context.lineTo(x + dx * end, y + dy * end);
	}
	context.stroke();
	context.restore();
}

function circle(context: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
	context.beginPath();
	context.arc(x, y, radius, 0, fullTurn);
}

function strokeCurve(context: CanvasRenderingContext2D, project: ProjectPoint, curve: readonly Vector[], front: boolean): void {
	context.beginPath();
	let previous: ReturnType<ProjectPoint> | undefined;
	for (const position of curve) {
		const point = project(position);
		const visible = (point.z >= 0) === front;
		if (!previous) {
			if (visible) context.moveTo(point.x, point.y);
		} else if ((previous.z >= 0) === front) {
			if (visible) context.lineTo(point.x, point.y);
			else {
				const fraction = previous.z / (previous.z - point.z);
				context.lineTo(previous.x + (point.x - previous.x) * fraction, previous.y + (point.y - previous.y) * fraction);
			}
		} else if (visible) {
			const fraction = previous.z / (previous.z - point.z);
			context.moveTo(previous.x + (point.x - previous.x) * fraction, previous.y + (point.y - previous.y) * fraction);
			context.lineTo(point.x, point.y);
		}
		previous = point;
	}
	context.stroke();
}
