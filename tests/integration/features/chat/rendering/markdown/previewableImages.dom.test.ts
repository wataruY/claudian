/** @vitest-environment jsdom */

import { makeImagesPreviewable } from '@/features/chat/rendering/markdown/previewableImages';

describe('makeImagesPreviewable', () => {
  it('wraps a Markdown image in a preview button', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p><img src="a.png" alt="a"></p>';
    makeImagesPreviewable(root);
    expect(root.querySelector('button > img')).not.toBeNull();
  });

  it('leaves an image inside a label alone, so clicking it still acts for the label\'s input', () => {
    const root = document.createElement('div');
    root.innerHTML = '<label><input type="radio"><div><img src="a.png" alt="a"></div></label>';
    makeImagesPreviewable(root);
    expect(root.querySelector('button')).toBeNull();
    root.querySelector('img')!.click();
    expect(root.querySelector('input')!.checked).toBe(true);
  });
});
