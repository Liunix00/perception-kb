
import crypto from 'node:crypto';

function token(len: number): string {
  return crypto.randomBytes(Math.ceil(len / 2)).toString('hex').slice(0, len);
}

export function newNodeId(existing: ReadonlySet<string>): string {
  for (;;) {
    const id = 'n-' + token(10);
    if (!existing.has(id)) return id;
  }
}

export function newResourceId(existing: ReadonlySet<string>): string {
  for (;;) {
    const id = 'r-' + token(10);
    if (!existing.has(id)) return id;
  }
}

export function newTrashId(existing: ReadonlySet<string>): string {
  for (;;) {
    const id = 'd' + Date.now().toString(36) + '-' + token(4);
    if (!existing.has(id)) return id;
  }
}

export function newLibraryId(): string {
  return 'lib-' + token(8);
}

export function newOpId(): string {
  return 'op-' + Date.now().toString(36) + '-' + token(4);
}
