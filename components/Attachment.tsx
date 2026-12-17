import React from 'react';
import { getAttachmentKind } from '../services/attachments';

interface Props {
  name: string;
  url: string;
  onImageClick: (url: string) => void;
}

export default function Attachment({ name, url, onImageClick }: Props) {
  const kind = getAttachmentKind(name);
  const [failed, setFailed] = React.useState(false);
  if (!failed && kind === 'image') {
    return <button type="button" className="block w-full" onClick={() => onImageClick(url)} aria-label={`Preview ${name}`}>
      <img src={url} alt={name} loading="lazy" className="block max-h-[420px] w-full object-contain" onError={() => setFailed(true)} />
    </button>;
  }
  return <div className="p-2">
    {!failed && kind === 'video' && <video controls preload="metadata" aria-label={name} src={url} className="max-h-[420px] w-full" onError={() => setFailed(true)} />}
    {!failed && kind === 'audio' && <audio controls preload="none" aria-label={name} src={url} className="w-full" onError={() => setFailed(true)} />}
    <a href={url} download={name} className="break-all text-sm text-[#087f6a] underline">{name}</a>
  </div>;
}
