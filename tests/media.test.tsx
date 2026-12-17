import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import Attachment from '../components/Attachment';
import { getAttachmentMimeType } from '../services/attachments';

test('images, videos, and audio use the matching browser controls', () => {
  for (const [name, tag] of [['photo.jpg', 'img'], ['clip.MP4', 'video'], ['voice.opus', 'audio']]) {
    const html = renderToStaticMarkup(<Attachment name={name} url="blob:synthetic" onImageClick={() => {}} />);
    assert.match(html, new RegExp('<' + tag + '\\b'));
  }
  assert.equal(getAttachmentMimeType('clip.MP4'), 'video/mp4');
});

test('documents expose a labeled download rather than an image', () => {
  const html = renderToStaticMarkup(<Attachment name="notes.pdf" url="blob:synthetic" onImageClick={() => {}} />);
  assert.match(html, /download="notes.pdf"/);
  assert.doesNotMatch(html, /<img\b/);
});
