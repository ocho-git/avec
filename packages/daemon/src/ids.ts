import { randomUUID } from 'node:crypto';
import type { Id } from '@avec/protocol';

export const newId = (prefix: string): Id => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
