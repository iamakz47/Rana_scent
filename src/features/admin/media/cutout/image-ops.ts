// Small, dependency-free raster helpers for the background cleanup
// (see ./compose.ts). Masks are Uint8Array (0/1), row-major, width × height.

// Separable Gaussian blur of a single float plane, matching OpenCV's
// GaussianBlur for float input: kernel radius from sigma (ksize =
// round(8σ + 1) | 1) and BORDER_REFLECT_101 at the edges.
export function gaussianBlur(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const size = Math.round(sigma * 8 + 1) | 1;
  const r = size >> 1;
  const kernel = new Float32Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const x = i - r;
    kernel[i] = Math.exp(-(x * x) / (2 * sigma * sigma));
    sum += kernel[i];
  }
  for (let i = 0; i < size; i++) kernel[i] /= sum;
  const reflect = (i: number, n: number) => {
    if (n === 1) return 0;
    while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
    return i;
  };
  const tmp = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      if (x >= r && x < width - r) {
        for (let k = 0; k < size; k++) acc += kernel[k] * src[row + x - r + k];
      } else {
        for (let k = 0; k < size; k++) acc += kernel[k] * src[row + reflect(x - r + k, width)];
      }
      tmp[row + x] = acc;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const inside = y >= r && y < height - r;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = 0; k < size; k++) {
        const yy = inside ? y - r + k : reflect(y - r + k, height);
        acc += kernel[k] * tmp[yy * width + x];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

// City-block (4-neighbour) distance from every pixel to the nearest set
// pixel of `mask`. Dilating with a 3×3 cross n times (scipy's default
// binary_dilation) is exactly `distance <= n`.
export function cityBlockDistance(mask: Uint8Array, width: number, height: number): Uint32Array {
  const INF = width + height + 1;
  const d = new Uint32Array(mask.length);
  for (let i = 0; i < mask.length; i++) d[i] = mask[i] ? 0 : INF;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x > 0 && d[i - 1] + 1 < d[i]) d[i] = d[i - 1] + 1;
      if (y > 0 && d[i - width] + 1 < d[i]) d[i] = d[i - width] + 1;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (x < width - 1 && d[i + 1] + 1 < d[i]) d[i] = d[i + 1] + 1;
      if (y < height - 1 && d[i + width] + 1 < d[i]) d[i] = d[i + width] + 1;
    }
  }
  return d;
}

// Offsets of OpenCV's MORPH_ELLIPSE structuring element of size 2r+1.
export function ellipseOffsets(r: number): Array<[number, number]> {
  const size = 2 * r + 1;
  const out: Array<[number, number]> = [];
  const invR2 = 1 / (r * r);
  for (let i = 0; i < size; i++) {
    const dy = i - r;
    if (Math.abs(dy) > r) continue;
    const dx = Math.round(r * Math.sqrt((r * r - dy * dy) * invR2));
    const j1 = Math.max(r - dx, 0);
    const j2 = Math.min(r + dx + 1, size);
    for (let j = j1; j < j2; j++) out.push([j - r, dy]);
  }
  return out;
}

// Binary dilation with an ellipse (pixels outside the image count as 0).
export function dilateEllipse(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  const offsets = ellipseOffsets(r);
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (mask[i]) continue;
      for (const [dx, dy] of offsets) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < width && yy >= 0 && yy < height && mask[yy * width + xx]) {
          out[i] = 1;
          break;
        }
      }
    }
  }
  return out;
}

// Binary erosion with an ellipse (pixels outside the image count as 1, as
// OpenCV does, so the image border never erodes the shape).
export function erodeEllipse(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
  const offsets = ellipseOffsets(r);
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      for (const [dx, dy] of offsets) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && xx < width && yy >= 0 && yy < height && !mask[yy * width + xx]) {
          out[i] = 0;
          break;
        }
      }
    }
  }
  return out;
}

// 4-connected component labels of the set pixels (0 = background) and the
// size of each component (index = label).
export function labelComponents(mask: Uint8Array, width: number, height: number): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(mask.length);
  const sizes = [0];
  const stack = new Int32Array(mask.length);
  let next = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    next++;
    let top = 0, size = 0;
    stack[top++] = start;
    labels[start] = next;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % width, y = (i - x) / width;
      if (x > 0 && mask[i - 1] && !labels[i - 1]) { labels[i - 1] = next; stack[top++] = i - 1; }
      if (x < width - 1 && mask[i + 1] && !labels[i + 1]) { labels[i + 1] = next; stack[top++] = i + 1; }
      if (y > 0 && mask[i - width] && !labels[i - width]) { labels[i - width] = next; stack[top++] = i - width; }
      if (y < height - 1 && mask[i + width] && !labels[i + width]) { labels[i + width] = next; stack[top++] = i + width; }
    }
    sizes.push(size);
  }
  return { labels, sizes };
}

// Set pixels belonging to a component that touches the image border.
export function touchingBorder(mask: Uint8Array, width: number, height: number): Uint8Array {
  const { labels } = labelComponents(mask, width, height);
  const edge = new Set<number>();
  for (let x = 0; x < width; x++) {
    edge.add(labels[x]);
    edge.add(labels[(height - 1) * width + x]);
  }
  for (let y = 0; y < height; y++) {
    edge.add(labels[y * width]);
    edge.add(labels[y * width + width - 1]);
  }
  edge.delete(0);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) if (labels[i] && edge.has(labels[i])) out[i] = 1;
  return out;
}

// Fills holes: background regions not 4-connected to the image border.
export function fillHoles(mask: Uint8Array, width: number, height: number): Uint8Array {
  const inverse = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) inverse[i] = mask[i] ? 0 : 1;
  const outside = touchingBorder(inverse, width, height);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}
