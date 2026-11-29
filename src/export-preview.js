const SAMPLES_PER_AXIS = 4;

export function createExportPreview(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return null;
  const thumbnail = context.createImageData(canvas.width, canvas.height);
  const { width, height, data: pixels } = thumbnail;
  const columns = new Int32Array(width * SAMPLES_PER_AXIS);
  const rows = new Int32Array(height * SAMPLES_PER_AXIS);

  return image => {
    const { data } = image;
    for (let index = 0; index < columns.length; index++) {
      columns[index] = Math.floor((index + 0.5) * image.width / columns.length) * 4;
    }
    for (let index = 0; index < rows.length; index++) {
      rows[index] = Math.floor((index + 0.5) * image.height / rows.length) * image.width * 4;
    }
    // Sample a small grid per pixel and average with alpha so fine transparent sparks remain visible.
    let target = 0;
    for (let y = 0; y < rows.length; y += SAMPLES_PER_AXIS) {
      for (let x = 0; x < columns.length; x += SAMPLES_PER_AXIS) {
        let red = 0, green = 0, blue = 0, alpha = 0;
        for (let dy = 0; dy < SAMPLES_PER_AXIS; dy++) {
          const row = rows[y + dy];
          for (let dx = 0; dx < SAMPLES_PER_AXIS; dx++) {
            const offset = row + columns[x + dx];
            const weight = data[offset + 3];
            red += data[offset] * weight;
            green += data[offset + 1] * weight;
            blue += data[offset + 2] * weight;
            alpha += weight;
          }
        }
        pixels[target++] = alpha ? red / alpha : 0;
        pixels[target++] = alpha ? green / alpha : 0;
        pixels[target++] = alpha ? blue / alpha : 0;
        pixels[target++] = alpha / (SAMPLES_PER_AXIS * SAMPLES_PER_AXIS);
      }
    }
    context.putImageData(thumbnail, 0, 0);
  };
}
