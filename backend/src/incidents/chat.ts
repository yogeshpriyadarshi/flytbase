import { attachmentLimit, attachmentTypes, type ChatDraft, type ChatContent } from '@cockpit/protocol';

export class ChatError extends Error {}

export function visibleTo(message: ChatContent, actorId: string) {
  return message.public || message.senderId === actorId || message.recipients.includes(actorId);
}

export function readAttachment(file: ChatDraft['file']) {
  if (file === undefined) return;
  if (!file || typeof file.name !== 'string' || !file.name.trim() || file.name.length > 160
    || !attachmentTypes.includes(file.type) || typeof file.base64 !== 'string') {
    throw new ChatError('Attach a JPEG, PNG, WebP, PDF or text file.');
  }
  const suffix = {
    'image/jpeg': /\.jpe?g$/i, 'image/png': /\.png$/i, 'image/webp': /\.webp$/i,
    'application/pdf': /\.pdf$/i, 'text/plain': /\.txt$/i,
  };
  if (!suffix[file.type].test(file.name) || /[\x00-\x1f\/\\\u202a-\u202e\u2066-\u2069]/.test(file.name)) {
    throw new ChatError('Use a file name with the correct extension.');
  }
  const bytes = Buffer.from(file.base64, 'base64');
  if (!bytes.length || bytes.length > attachmentLimit || bytes.toString('base64') !== file.base64) {
    throw new ChatError('Choose a nonempty file up to 5 MB.');
  }
  const header = bytes.subarray(0, 12).toString('latin1');
  const valid = {
    'image/jpeg': header.startsWith('\xff\xd8\xff'),
    'image/png': header.startsWith('\x89PNG\r\n\x1a\n'),
    'image/webp': header.startsWith('RIFF') && header.slice(8) === 'WEBP',
    'application/pdf': header.startsWith('%PDF-'),
    'text/plain': !bytes.includes(0),
  };
  if (!valid[file.type]) throw new ChatError('The file content does not match its type.');
  return bytes;
}
