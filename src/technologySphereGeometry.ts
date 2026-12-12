export type Vector = [number, number, number];
export type Rotation = [number, number, number, number];

export const identity: Rotation = [1, 0, 0, 0];
export const front: Vector = [0, 0, 1];
export const up: Vector = [0, 1, 0];
export const right: Vector = [1, 0, 0];
export const fullTurn = 2 * Math.PI;
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const dot = ([a, b, c]: Vector, [x, y, z]: Vector) => a * x + b * y + c * z;
const cross = ([a, b, c]: Vector, [x, y, z]: Vector): Vector => [b * z - c * y, c * x - a * z, a * y - b * x];
const radians = (degrees: number) => degrees * Math.PI / 180;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));

export function normalized<T extends Vector | Rotation>(vector: T): T {
	const length = Math.hypot(...vector) || 1;
	return vector.map(value => value / length) as T;
}

export function multiply([w, a, b, c]: Rotation, [t, x, y, z]: Rotation): Rotation {
	return [w * t - a * x - b * y - c * z, w * x + a * t + b * z - c * y,
		w * y - a * z + b * t + c * x, w * z + a * y - b * x + c * t];
}

export function inverse([w, x, y, z]: Rotation): Rotation { return [w, -x, -y, -z]; }

export function axisRotation([x, y, z]: Vector, angle: number): Rotation {
	const sine = Math.sin(angle / 2);
	return [Math.cos(angle / 2), x * sine, y * sine, z * sine];
}

export function rotate([w, x, y, z]: Rotation, point: Vector): Vector {
	const axis: Vector = [x, y, z];
	const first = cross(axis, point);
	const second = cross(axis, first);
	return [point[0] + 2 * (w * first[0] + second[0]), point[1] + 2 * (w * first[1] + second[1]),
		point[2] + 2 * (w * first[2] + second[2])];
}

export function face(point: Vector, current: Rotation): Rotation {
	const from = rotate(current, point);
	if (from[2] < -.999999) return normalized(multiply(axisRotation(up, Math.PI), current));
	const turn = normalized<Rotation>([1 + from[2], ...cross(from, front)]);
	return normalized(multiply(turn, current));
}

export function interpolateRotation(from: Rotation, to: Rotation, amount: number): Rotation {
	const sameHemisphere = from.reduce((sum, value, index) => sum + value * to[index]!, 0) >= 0;
	return normalized(from.map((value, index) => value * (1 - amount) + to[index]! * amount * (sameHemisphere ? 1 : -1)) as Rotation);
}

export function onSphere(longitude: number, latitude: number): Vector {
	return [Math.sin(longitude) * Math.cos(latitude), Math.sin(latitude), Math.cos(longitude) * Math.cos(latitude)];
}

export function mixPoint(a: Vector, b: Vector, t: number): Vector {
	return normalized([a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t]);
}

export function arc(a: Vector, b: Vector): Vector[] {
	const angle = Math.acos(clamp(dot(a, b), -1, 1));
	let tangent = normalized(b.map((value, index) => value - a[index]! * Math.cos(angle)) as Vector);
	if (angle > Math.PI - .00001) tangent = normalized(cross(Math.abs(a[1]) > .9 ? right : up, a));
	return Array.from({ length: 33 }, (_, step) => along(a, tangent, angle * step / 32));
}

function along(point: Vector, tangent: Vector, angle: number): Vector {
	return point.map((value, index) => value * Math.cos(angle) + tangent[index]! * Math.sin(angle)) as Vector;
}

const homeLocations = [[-23, 21], [25, 35], [55, -23], [-55, -22], [8, -36], [79, 10], [-106, 46], [134, -30]];
const childAngles: Record<number, number[]> = {
	1: [48], 2: [142, -22], 3: [140, 22, -76], 4: [146, 46, -27, -120], 5: [148, 63, -9, -79, -150],
};

export function overviewPoint(index: number, count: number): Vector {
	const location = count <= homeLocations.length ? homeLocations[index] : undefined;
	if (location) return onSphere(radians(location[0]!), radians(location[1]!));
	const latitude = Math.asin(1 - 2 * (index + .5) / count);
	return onSphere(index * goldenAngle + .5, latitude);
}

export function childPoint(index: number, count: number, parent: Vector, home: Rotation): Vector {
	const degrees = childAngles[count]?.[index];
	const angle = degrees === undefined ? index * goldenAngle + .6 : radians(degrees);
	const distance = degrees === undefined ? .37 + 1.13 * Math.sqrt((index + .5) / count) : radians(index % 2 ? 49 : 40);
	const tangent = rotate(inverse(home), [Math.cos(angle), Math.sin(angle), 0]);
	return along(parent, tangent, distance);
}

export function projection(rotation: Rotation, centerX: number, centerY: number, radius: number) {
	const undone = inverse(rotation);
	const x = rotate(undone, right), y = rotate(undone, up), z = rotate(undone, front);
	return (point: Vector) => ({ x: centerX + radius * dot(x, point), y: centerY - radius * dot(y, point), z: dot(z, point) });
}
