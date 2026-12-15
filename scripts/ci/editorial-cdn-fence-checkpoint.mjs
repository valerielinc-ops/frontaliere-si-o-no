#!/usr/bin/env node
import { requestEditorialCdnCheckpoint } from '../lib/editorial-cdn-checkpoint-channel.mjs';

try {
  const socket = process.env.EDITORIAL_CDN_FENCE_SOCKET;
  if (!socket) throw new Error('Editorial CDN checkpoint requires its private socket');
  await requestEditorialCdnCheckpoint(socket, process.argv.slice(2));
} catch {
  console.error('Editorial CDN mutation checkpoint was held');
  process.exitCode = 1;
}
