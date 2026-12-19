/** 在 Chromium 页面内执行。只报告实际裁切风险，滚动区域和省略号另行人工核对。 */
export function inspectGeometry() {
  const root = document.documentElement;
  const region = document.activeElement?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1)
    || document.querySelector('#moreMenu:not([hidden])') || document.body;
  const issues = [];
  let controls = 0;
  const label = el => el.id ? '#' + el.id
    : el.localName + (el.classList[0] ? '.' + el.classList[0] : '') + ' '
      + (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 16);
  if (root.scrollWidth > root.clientWidth + 1 || root.scrollHeight > root.clientHeight + 1) {
    issues.push({ kind: 'document', dx: root.scrollWidth - root.clientWidth, dy: root.scrollHeight - root.clientHeight });
  }

  for (const el of [region, ...region.querySelectorAll('*')]) {
    if (el.closest('svg,.cm-announced,.cm-scroller,.cm-measure,.cm-tooltip,[aria-hidden=true],.sr-only,.visually-hidden')) continue;
    if (el.closest('details:not([open])') && !el.closest('summary')) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.opacity === '0' || style.display === 'inline') continue;
    const dx = el.scrollWidth - el.clientWidth;
    const dy = el.scrollHeight - el.clientHeight;
    if (el.childElementCount && !el.matches('button') && style.position !== 'absolute'
      && ((dx > 2 && style.overflowX === 'hidden' && style.textOverflow !== 'ellipsis')
        || (dy > 3 && style.overflowY === 'hidden'))) {
      issues.push({ kind: 'overflow', element: label(el), dx, dy });
    }
    if (!el.matches('button,input,textarea,select,.cm-editor,[tabindex]:not([tabindex="-1"]),'
      + '.batch-records,.record-table__grid,.examples__choices,.cmp__body')) continue;
    controls++;
    // 拦截布局意外压扁的原生控件。此阈值不用于判断 WCAG 点击目标尺寸。
    if (el.matches('input:not([type=checkbox]),textarea,select,button') && (box.width < 14 || box.height < 14)) {
      issues.push({ kind: 'tiny', element: label(el), width: Math.floor(box.width), height: Math.floor(box.height) });
    }
    // 横纵轴分别追溯至第一个确实能滚动的祖先。允许边框、焦点环与像素舍入差异。
    let checkX = true;
    let checkY = true;
    for (let parent = el.parentElement; parent && (checkX || checkY); parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      const rect = parent.getBoundingClientRect();
      if (checkX && ['hidden', 'clip'].includes(css.overflowX) && (box.x < rect.x - 3 || box.right > rect.right + 3)) {
        issues.push({ kind: 'clipX', element: label(el), container: label(parent) });
      }
      if (checkY && ['hidden', 'clip'].includes(css.overflowY) && (box.y < rect.y - 3 || box.bottom > rect.bottom + 3)) {
        issues.push({ kind: 'clipY', element: label(el), container: label(parent) });
      }
      if (['scroll', 'auto'].includes(css.overflowX) && parent.scrollWidth > parent.clientWidth) checkX = false;
      if (['scroll', 'auto'].includes(css.overflowY) && parent.scrollHeight > parent.clientHeight) checkY = false;
    }
    if (checkX && (box.left < -3 || box.right > root.clientWidth + 3)) {
      issues.push({ kind: 'viewportX', element: label(el) });
    }
    if (checkY && (box.top < -3 || box.bottom > root.clientHeight + 3)) {
      issues.push({ kind: 'viewportY', element: label(el) });
    }
  }
  return { controls, issues };
}
