export const applyTransform3d = (element, x = 0, y = 0, z = 0) => {
  if (!element) {
    return;
  }

  const transform = `translate3d(${x}px, ${y}px, ${z}px)`;
  element.style.transform = transform;
};

export const clamp = (value, min, max) => {
  return value <= min ? min : value >= max ? max : value;
};
