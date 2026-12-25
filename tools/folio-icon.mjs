// The paths use the 108-unit Android adaptive canvas. Keep the book and
// starlight within the centre so the tips survive a circular mask.
export const night = [0x29, 0x21, 0x49];

// Keep curves in the vector assets. Sample them only for legacy PNG launchers.
function shape(fill, start, ...segments) {
  const points = [start];
  let d = 'M' + start;
  for (const segment of segments) {
    if (segment.length === 2) {
      d += ' L' + segment;
      points.push(segment);
      continue;
    }
    const [x, y] = points.at(-1);
    const [a, b, c, e, f, g] = segment;
    d += ' C' + segment;
    for (let step = 1; step <= 16; step++) {
      const t = step / 16, u = 1 - t;
      const cubic = (v, i, j, k) => u ** 3 * v + 3 * t * u * u * i + 3 * u * t * t * j + t ** 3 * k;
      points.push([cubic(x, a, c, f), cubic(y, b, e, g)]);
    }
  }
  return {
    kind: 'polygon', d: d + ' Z', points, alpha: 1,
    colour: fill.match(/../g).map(part => parseInt(part, 16)),
    bounds: [0, 1].map(axis => {
      const values = points.map(p => p[axis]);
      return [Math.min(...values), Math.max(...values)];
    }),
  };
}

function star(x, y, radius, colour) {
  const r = radius, k = r * 0.24, w = r * 0.83;
  return shape(colour, [x, y-r],
    [x+k, y-k, x+k, y-k, x+w, y],
    [x+k, y+k, x+k, y+k, x, y+r],
    [x-k, y+k, x-k, y+k, x-w, y],
    [x-k, y-k, x-k, y-k, x, y-r]);
}

export const folio = [
  // Lower leaves sweep out from the binding.
  shape('42bcae', [26, 47], [28, 46, 29, 46, 30, 46], [30, 62],
    [30, 64, 31, 65, 33, 65], [41, 66, 47, 69, 52, 76],
    [42, 71, 35, 71, 28, 71], [26, 71, 26, 70, 26, 69]),
  shape('f27b78', [82, 47], [80, 46, 79, 46, 78, 46], [78, 62],
    [78, 64, 77, 65, 75, 65], [67, 66, 61, 69, 56, 76],
    [66, 71, 73, 71, 80, 71], [82, 71, 82, 70, 82, 69]),
  // The two open pages.
  shape('9cf0d5', [33, 39], [33, 38, 34, 37, 35, 37.5],
    [46, 40, 52.5, 47, 52.5, 56], [52.5, 71],
    [48, 65, 41, 63, 34.5, 62], [33, 61.8, 33, 61, 33, 60]),
  shape('ffdfab', [75, 39], [75, 38, 74, 37, 73, 37.5],
    [62, 40, 55.5, 47, 55.5, 56], [55.5, 71],
    [60, 65, 67, 63, 73.5, 62], [75, 61.8, 75, 61, 75, 60]),
  // Folded corners catching the light.
  shape('d9ffec', [33, 39], [33, 38, 34, 37, 35, 37.5],
    [46, 40, 52.5, 47, 52.5, 56], [45, 53, 38, 45, 33, 39]),
  shape('fff5d9', [75, 39], [75, 38, 74, 37, 73, 37.5],
    [62, 40, 55.5, 47, 55.5, 56], [63, 53, 70, 45, 75, 39]),
  star(54, 34, 11.5, 'ffc457'),
  star(40, 30.5, 3.3, 'aff5db'),
  star(67.5, 29.5, 4, 'ff998c'),
];
