/**
 * 为 axe 无法判定的文字提供人工核查线索。仅估算计算样式的前景和逐层合成的纯色背景。
 * 这不会解析其他元素遮挡、图片、原生控件绘制、抗锯齿或焦点状态，也不改写 axe 结论。
 * 经 page.evaluate 在本地测试页执行，不能依赖外部闭包。
 */
export function contrastHints(incomplete) {
  const targets = incomplete.filter(issue => issue.id === 'color-contrast').flatMap(issue => issue.nodes);
  if (!targets.length) return [];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const paint = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  };
  const sample = () => Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  const luminance = rgb => rgb.reduce((sum, octet, index) => {
    const s = octet / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
  return targets.map(({ target }) => {
    // 目前测试页无 iframe 和 Shadow DOM。遇到跨文档或不唯一的目标，留给人工核对。
    const matches = target.length === 1 ? document.querySelectorAll(target[0]) : [];
    if (matches.length !== 1) return { target, notes: ['ambiguous'] };
    const node = matches[0];
    const notes = new Set();
    const layers = [];
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.backgroundImage !== 'none') notes.add('image');
      if (style.opacity !== '1' || style.mixBlendMode !== 'normal' || style.filter !== 'none') notes.add('effect');
      layers.unshift(style.backgroundColor);
    }
    const rect = node.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!hit || !(node.contains(hit) || hit.contains(node))) notes.add('center-not-visible');
    if (node.matches('input,select,textarea')) notes.add('control');
    if (node.closest('[disabled],[aria-disabled="true"]')) notes.add('disabled');

    paint('#fff');
    layers.forEach(paint);
    const background = sample();
    paint(getComputedStyle(node).color);
    const foreground = sample();
    const a = luminance(background), b = luminance(foreground);
    const estimated = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return { target, estimated: Number(estimated.toFixed(3)), background, foreground, notes: [...notes] };
  });
}
